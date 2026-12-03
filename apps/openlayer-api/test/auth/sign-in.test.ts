import { randomBytes } from 'node:crypto'

import type { FakeIdentityProvider } from '@openlayer/identity/testing'
import { codeChallengeOf, seedIdentity } from '@openlayer/identity/testing'
import { LoginResultSchema, MeSchema } from '@openlayer/openlayer-api-contract/api/auth/session'
import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
} from '@openlayer/test-fixtures/external-test-services'
import { Effect } from 'effect'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import z from 'zod/v4'

import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb, type TestDb } from '../utils/test-db'

const fake = vi.hoisted(() => ({ identityProvider: undefined as FakeIdentityProvider | undefined }))

// The app's Identity runs the real ledger and directory on the test database; only the provider is fake.
vi.mock('../../src/identity', async (importOriginal) => {
	const original = await importOriginal<typeof import('../../src/identity')>()
	const { Identity, makeIdentity } = await import('@openlayer/identity')
	const { FakeIdentityProvider } = await import('@openlayer/identity/testing')
	const { PostgresDb } = await import('../../src/effects/services/postgres/postgres-db.service')
	const { Effect, Layer } = await import('effect')
	const identityProvider = new FakeIdentityProvider()
	fake.identityProvider = identityProvider
	return {
		...original,
		IdentityLive: Layer.effect(
			Identity,
			Effect.gen(function* () {
				const postgres = yield* PostgresDb
				return makeIdentity({ db: postgres.client, identityProvider })
			}),
		),
	}
})

await requireExternalTestServices()

type AppFetch = (request: Request) => Response | Promise<Response>

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

const pkcePair = () => {
	const codeVerifier = randomBytes(32).toString('base64url')
	return { codeVerifier, codeChallenge: codeChallengeOf(codeVerifier) }
}

describe('sign-in procedures through the API', () => {
	let testDb: TestDb | undefined
	let fetchApp: AppFetch | undefined
	let allowedOrigin = ''
	let memberId = ''
	let codes = 0

	const provider = () => {
		if (!fake.identityProvider) throw new Error('the identity provider mock was not loaded')
		return fake.identityProvider
	}

	const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
		if (!fetchApp) throw new Error('app not initialized')
		const response = await fetchApp(
			new Request(`http://sign-in.test/rpc/api/v1/${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(body),
			}),
		)
		return { status: response.status, setCookie: response.headers.get('set-cookie'), body: await response.json() }
	}

	/** The provider grants a code for `subject`; the client completes the login with `codeVerifier`. */
	const completeBrowserLogin = (input: {
		client: 'web' | 'cloud' | 'desktop'
		subject: string
		codeVerifier?: string
		redirectUri?: string
	}) => {
		const { codeVerifier, codeChallenge } = pkcePair()
		codes += 1
		const code = `code-${codes}`
		provider().grantAuthorizationCode({ code, codeChallenge, identity: { subject: input.subject } })
		return post('auth/login/complete', {
			client: input.client,
			redirectUri: input.redirectUri ?? 'https://app.sign-in.test/auth/callback',
			code,
			codeVerifier: input.codeVerifier ?? codeVerifier,
		})
	}

	const sessionTokenOf = (setCookie: string | null) => setCookie?.match(/^openlayer_session=([^;]+);/)?.[1] ?? ''

	beforeAll(async () => {
		testDb = await createTestDb('sign_in')
		const databaseUrl = formatPostgresDatabaseUrl(getExternalTestServicesConfig(), testDb.databaseName)
		process.env.DATABASE_URL = databaseUrl
		process.env.DURABLE_STREAMS_ORIGIN ??= 'http://durable-streams.sign-in.test'
		process.env.APP_ORIGIN ??= 'https://app.sign-in.test'
		allowedOrigin = process.env.APP_ORIGIN

		const seeded = await run(
			seedIdentity(testDb.db, {
				users: [
					{ subject: 'subject-member' },
					{ subject: 'subject-disabled', status: 'disabled' },
					{ subject: 'subject-invited' },
					{ subject: 'subject-outsider' },
				],
				memberships: [{ user: 0 }, { user: 2, status: 'invited' }],
			}),
		)
		memberId = seeded.userIds[0] ?? ''

		const { app } = await import('../../src/app')
		fetchApp = (request) => app.fetch(request)
	}, 60_000)

	afterEach(() => {
		vi.unstubAllEnvs()
	})

	afterAll(async () => {
		const { appRuntime } = await import('../../src/effects/app-runtime')
		await appRuntime.dispose()
		await testDb?.cleanup()
	}, 30_000)

	it('signs a web user in with an httpOnly cookie that authenticates only from an allowed origin', async () => {
		// Given a known person who completes a browser login from the web app
		const login = await completeBrowserLogin({ client: 'web', subject: 'subject-member' })

		// Then the session travels only in an httpOnly cookie, and the body carries no token
		expect(login.status).toBe(200)
		expect(login.setCookie).toMatch(
			/^openlayer_session=ols_[^;]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Expires=/,
		)
		const result = LoginResultSchema.parse(login.body)
		expect(result.session).toBeNull()
		expect(result.me.user.id).toBe(memberId)
		expect(result.me).toMatchObject({ role: 'member', administers: false })

		// And the cookie authenticates a request from the app origin, but not from another origin or none
		const cookie = `openlayer_session=${sessionTokenOf(login.setCookie)}`
		expect((await post('auth/session/me', {}, { cookie, origin: allowedOrigin })).status).toBe(200)
		expect((await post('auth/session/me', {}, { cookie, origin: 'https://evil.sign-in.test' })).status).toBe(401)
		expect((await post('auth/session/me', {}, { cookie })).status).toBe(401)
	})

	it('refuses the removed cloud client and returns the token in the body to the desktop app', async () => {
		const cloud = await completeBrowserLogin({ client: 'cloud', subject: 'subject-member' })
		const desktop = await completeBrowserLogin({
			client: 'desktop',
			subject: 'subject-member',
			redirectUri: 'openlayer-local-test://oauth/callback',
		})

		expect(cloud.status).toBe(400)
		expect(cloud.setCookie).toBeNull()
		expect(desktop.status).toBe(200)
		expect(desktop.setCookie).toBeNull()
		const session = LoginResultSchema.parse(desktop.body).session
		expect(session).toMatch(/^ols_/)
		const me = await post('auth/session/me', {}, { authorization: `Bearer ${session}` })
		expect(MeSchema.parse(me.body).user.id).toBe(memberId)
	})

	it('rejects a code redeemed with another PKCE verifier', async () => {
		const login = await completeBrowserLogin({
			client: 'web',
			subject: 'subject-member',
			codeVerifier: pkcePair().codeVerifier,
		})

		expect(login.status).toBe(401)
		expect(login.body).toMatchObject({ code: 'LOGIN_REJECTED', data: { reason: 'invalid_grant' } })
		expect(login.setCookie).toBeNull()
	})

	it('refuses a person without an openlayer account and a disabled user', async () => {
		const unknown = await completeBrowserLogin({ client: 'web', subject: 'subject-unknown' })
		const disabled = await completeBrowserLogin({ client: 'web', subject: 'subject-disabled' })

		expect(unknown.body).toMatchObject({ code: 'LOGIN_REJECTED', data: { reason: 'no_account' } })
		expect(disabled.body).toMatchObject({ code: 'LOGIN_REJECTED', data: { reason: 'user_disabled' } })
	})

	it('accepts a pending invitation at sign-in and refuses a person who is not a member', async () => {
		// Given an invited person and a person with an account but no membership
		const invited = await completeBrowserLogin({ client: 'web', subject: 'subject-invited' })
		const outsider = await completeBrowserLogin({ client: 'web', subject: 'subject-outsider' })

		// Then the invitation becomes a membership, and the outsider is told to ask an admin
		expect(invited.status).toBe(200)
		expect(LoginResultSchema.parse(invited.body).me).toMatchObject({ role: 'member', administers: false })
		expect(outsider.body).toMatchObject({ code: 'LOGIN_REJECTED', data: { reason: 'not_a_member' } })
		expect(outsider.setCookie).toBeNull()
	})

	it('completes a device login with the token in the body', async () => {
		const challenge = await post('auth/device/begin', { client: 'cli' })
		const { deviceCode } = z.object({ deviceCode: z.string() }).parse(challenge.body)
		provider().scriptDevicePolls(deviceCode, [
			{ status: 'pending' },
			{
				status: 'complete',
				identity: {
					subject: 'subject-member',
					email: 'member@sign-in.test',
					emailVerified: true,
					firstName: null,
					lastName: null,
				},
			},
		])

		const pending = await post('auth/device/poll', { client: 'cli', deviceCode })
		const complete = await post('auth/device/poll', { client: 'cli', deviceCode })

		expect(pending.body).toEqual({ status: 'pending' })
		expect(complete.setCookie).toBeNull()
		expect(complete.body).toMatchObject({
			status: 'complete',
			result: { session: expect.stringMatching(/^ols_/), me: { role: 'member' } },
		})
	})

	it('lists the sign-in sessions and marks the one making the request', async () => {
		const desktop = await completeBrowserLogin({
			client: 'desktop',
			subject: 'subject-member',
			redirectUri: 'http://127.0.0.1/callback',
		})

		const sessions = await post(
			'auth/session/list',
			{},
			{ authorization: `Bearer ${LoginResultSchema.parse(desktop.body).session}` },
		)

		expect(sessions.status).toBe(200)
		const listed = z
			.array(z.object({ clientKind: z.string().nullable(), current: z.boolean() }))
			.parse(sessions.body)
		expect(listed.filter((session) => session.current)).toEqual([{ clientKind: 'desktop', current: true }])
	})

	it('ends the presenting session, clears the cookie and returns the provider logout URL', async () => {
		const login = await completeBrowserLogin({ client: 'web', subject: 'subject-member' })
		const headers = { cookie: `openlayer_session=${sessionTokenOf(login.setCookie)}`, origin: allowedOrigin }

		const ended = await post('auth/session/end', { postLogoutRedirectUri: `${allowedOrigin}/` }, headers)

		expect(ended.status).toBe(200)
		expect(ended.body).toEqual({
			identityProviderLogoutUrl: `https://idp.test/end_session?post_logout_redirect_uri=${encodeURIComponent(`${allowedOrigin}/`)}`,
		})
		expect(ended.setCookie).toMatch(/^openlayer_session=; HttpOnly; .*Expires=Thu, 01 Jan 1970 00:00:00 GMT/)
		expect((await post('auth/session/me', {}, headers)).status).toBe(401)
	})

	it('names the parent domain on the cookie when OPENLAYER_SESSION_COOKIE_DOMAIN is set', async () => {
		vi.stubEnv('OPENLAYER_SESSION_COOKIE_DOMAIN', 'sign-in.test')
		const login = await completeBrowserLogin({ client: 'web', subject: 'subject-member' })
		vi.stubEnv('OPENLAYER_SESSION_COOKIE_DOMAIN', '')
		const hostOnly = await completeBrowserLogin({ client: 'web', subject: 'subject-member' })

		expect(login.setCookie).toMatch(/; Domain=sign-in\.test$/)
		expect(hostOnly.setCookie).not.toMatch(/Domain=/)
	})

	it('answers 503 while the identity provider is unavailable', async () => {
		provider().failNextCall()

		const login = await completeBrowserLogin({ client: 'web', subject: 'subject-member' })

		expect(login.status).toBe(503)
		expect(login.body).toMatchObject({ code: 'IDENTITY_PROVIDER_UNAVAILABLE' })
	})
})
