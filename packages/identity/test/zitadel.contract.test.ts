// Contract test: the real adapter against a live Zitadel. Skipped unless ZITADEL_CONTRACT_URL is set.
//
//   ZITADEL_CONTRACT_URL                    canonical issuer, e.g. https://auth.<stack>.localhost
//   ZITADEL_CONTRACT_INTERNAL_URL           optional private base URL (devstack: http://127.0.0.1:<zitadel api port>)
//   ZITADEL_CONTRACT_PROVISIONING_FILE      output of scripts/provision-zitadel.ts
//   ZITADEL_CONTRACT_LOGIN_CLIENT_PAT_FILE  the IAM_LOGIN_CLIENT PAT, which issues codes headlessly as Login UI v2 does
//
// The devstack reference (.claude/skills/test-it-locally/references/devstack.md) shows the run.

import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'

import { Effect, Redacted } from 'effect'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
	type BrowserClientKind,
	type ClientKind,
	type IdentityProvider,
	LoginRejectedError,
	makeZitadelIdentityProvider,
} from '../src/index'
import { codeChallengeOf } from '../src/testing'

const issuer = process.env.ZITADEL_CONTRACT_URL ?? ''
const internalUrl = process.env.ZITADEL_CONTRACT_INTERNAL_URL || null

interface Provisioning {
	readonly organizationId: string
	readonly clients: Record<ClientKind, { clientId: string; clientSecret: string | null; redirectUris: Array<string> }>
	readonly serviceAccount: { clientId: string; clientSecret: string }
}

/** A Zitadel call as Login UI v2 or the service account makes it, over the same route as the adapter. */
function zitadel(path: string, init: { token?: string; body?: string; contentType?: string } = {}) {
	const target = new URL(`${internalUrl ?? issuer}${path}`)
	const headers: Record<string, string> = { 'Content-Type': init.contentType ?? 'application/json' }
	if (internalUrl) Object.assign(headers, { Host: new URL(issuer).host, 'X-Forwarded-Proto': 'https' })
	if (init.token) headers.Authorization = init.token
	return new Promise<{ status: number; location: string | undefined; json: Record<string, unknown> }>(
		(resolve, reject) => {
			const outgoing = request(
				target,
				{ method: init.body === undefined ? 'GET' : 'POST', headers },
				(response) => {
					const chunks: Array<Buffer> = []
					response.on('data', (chunk: Buffer) => chunks.push(chunk))
					response.on('end', () => {
						const text = Buffer.concat(chunks).toString()
						const json = response.headers['content-type']?.includes('json') ? JSON.parse(text) : {}
						resolve({ status: response.statusCode ?? 0, location: response.headers.location, json })
					})
				},
			)
			outgoing.on('error', reject)
			outgoing.end(init.body)
		},
	)
}

const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))

describe.skipIf(!issuer)('Zitadel contract against a live instance', () => {
	let provisioning: Provisioning
	let loginClient: string
	let identityProvider: IdentityProvider
	let subject: string
	const email = `contract-${randomUUID().slice(0, 8)}@example.invalid`
	const password = `Contract-${randomUUID()}-1`

	const loginClientCall = (service: string, method: string, body: object) =>
		zitadel(`/zitadel.${service}/${method}`, { token: loginClient, body: JSON.stringify(body) })

	const session = async () => {
		const reply = await loginClientCall('session.v2.SessionService', 'CreateSession', {
			checks: { user: { loginName: email }, password: { password } },
		})
		return {
			status: reply.status,
			session: { sessionId: reply.json.sessionId, sessionToken: reply.json.sessionToken },
		}
	}

	/** Issues a code exactly as Login UI v2 does after a password check: authorize, session, callback. */
	async function issueCode(client: BrowserClientKind, redirectUri: string) {
		const { code, codeVerifier, nonce } = await callbackWith(client, redirectUri, (await session()).session)
		expect(code).not.toBe('')
		return { code, codeVerifier, nonce }
	}

	/**
	 * Login UI v2 completes an authorization request with a session it already holds in its cookie,
	 * without asking for the password again. Returns an empty code when Zitadel refuses the session.
	 */
	async function callbackWith(client: BrowserClientKind, redirectUri: string, kept: unknown) {
		const codeVerifier = randomBytes(32).toString('base64url')
		const codeChallenge = codeChallengeOf(codeVerifier)
		const authorize = new URL(
			identityProvider.authorizationUrl({
				client,
				redirectUri,
				codeChallenge,
				state: 'contract-state',
				nonce: codeChallenge,
			}),
		)
		expect(authorize.origin).toBe(new URL(issuer).origin)
		const redirect = await zitadel(`${authorize.pathname}${authorize.search}`)
		const authRequestId = new URL(redirect.location ?? '', issuer).searchParams.get('authRequest')
		expect(authRequestId, `authorize answered HTTP ${redirect.status}`).toMatch(/^V2_/)
		const callback = await loginClientCall('oidc.v2.OIDCService', 'CreateCallback', {
			authRequestId,
			session: kept,
		})
		const code =
			callback.status === 200 ? (new URL(String(callback.json.callbackUrl)).searchParams.get('code') ?? '') : ''
		return { code, codeVerifier, nonce: codeChallenge }
	}

	let serviceToken = ''
	const serviceAccountCall = async (method: string, body: object) => {
		if (!serviceToken) {
			const { clientId, clientSecret } = provisioning.serviceAccount
			const token = await zitadel('/oauth/v2/token', {
				token: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
				contentType: 'application/x-www-form-urlencoded',
				body: new URLSearchParams({
					grant_type: 'client_credentials',
					scope: 'openid urn:zitadel:iam:org:project:id:zitadel:aud',
				}).toString(),
			})
			serviceToken = `Bearer ${String(token.json.access_token)}`
		}
		return zitadel(`/zitadel.user.v2.UserService/${method}`, { token: serviceToken, body: JSON.stringify(body) })
	}

	beforeAll(async () => {
		provisioning = JSON.parse(readFileSync(process.env.ZITADEL_CONTRACT_PROVISIONING_FILE ?? '', 'utf8'))
		loginClient = `Bearer ${readFileSync(process.env.ZITADEL_CONTRACT_LOGIN_CLIENT_PAT_FILE ?? '', 'utf8').trim()}`
		const clients = Object.fromEntries(
			Object.entries(provisioning.clients).map(([kind, { clientId, clientSecret }]) => [
				kind,
				{ clientId, clientSecret: clientSecret === null ? null : Redacted.make(clientSecret) },
			]),
		) as Record<ClientKind, { clientId: string; clientSecret: Redacted.Redacted | null }>
		// Startup asserts that discovery over the internal URL reports the canonical issuer (E2).
		identityProvider = await Effect.runPromise(
			makeZitadelIdentityProvider({
				issuer,
				internalUrl,
				organizationId: provisioning.organizationId,
				clients,
				serviceAccount: {
					clientId: provisioning.serviceAccount.clientId,
					clientSecret: Redacted.make(provisioning.serviceAccount.clientSecret),
				},
			}),
		)
	})

	afterAll(async () => {
		if (subject) await serviceAccountCall('DeleteUser', { userId: subject })
	})

	it('ensures a person once by email, whatever its case', async () => {
		const first = await Effect.runPromise(
			identityProvider.ensureUser({ email, firstName: 'Contract', lastName: null }),
		)
		const again = await Effect.runPromise(
			identityProvider.ensureUser({ email: email.toUpperCase(), firstName: null, lastName: null }),
		)
		expect(again).toEqual(first)
		subject = first.subject
		expect(subject).toMatch(/^\d+$/)
	})

	it('creates an invite link to the Login UI v2 verify page with a code Zitadel accepts', async () => {
		const { url } = await Effect.runPromise(identityProvider.createSetupLink({ subject, purpose: 'invite' }))
		const link = new URL(url)
		expect(`${link.origin}${link.pathname}`).toBe(`${issuer}/ui/v2/login/verify`)
		expect(link.searchParams.get('userId')).toBe(subject)
		expect(link.searchParams.get('invite')).toBe('true')
		const verified = await loginClientCall('user.v2.UserService', 'VerifyInviteCode', {
			userId: subject,
			verificationCode: link.searchParams.get('code'),
		})
		expect(verified.status, JSON.stringify(verified.json)).toBe(200)
	})

	it('creates a password reset link whose code sets the password on the Login UI v2 page (E3)', async () => {
		const { url } = await Effect.runPromise(
			identityProvider.createSetupLink({ subject, purpose: 'password_reset' }),
		)
		const link = new URL(url)
		expect(`${link.origin}${link.pathname}`).toBe(`${issuer}/ui/v2/login/password/set`)
		expect(link.searchParams.get('userId')).toBe(subject)
		expect(link.searchParams.get('organization')).toBe(provisioning.organizationId)
		// What the password/set page submits when the person chooses a password.
		const set = await loginClientCall('user.v2.UserService', 'SetPassword', {
			userId: subject,
			newPassword: { password, changeRequired: false },
			verificationCode: link.searchParams.get('code'),
		})
		expect(set.status, JSON.stringify(set.json)).toBe(200)
		expect((await session()).status).toBe(200)
	})

	it('locks and unlocks sign-in globally, idempotently', async () => {
		await Effect.runPromise(identityProvider.setLoginEnabled(subject, false))
		await Effect.runPromise(identityProvider.setLoginEnabled(subject, false))
		expect((await session()).status).toBe(400)
		await Effect.runPromise(identityProvider.setLoginEnabled(subject, true))
		await Effect.runPromise(identityProvider.setLoginEnabled(subject, true))
		expect((await session()).status).toBe(200)
	})

	it.each([
		['web', 'its https callback', (uris: Array<string>) => uris[0]],
		['desktop', 'its custom scheme', (uris: Array<string>) => uris.find((uri) => !uri.startsWith('http'))],
		['desktop', 'a loopback port it never registered', () => 'http://127.0.0.1:53123/callback'],
	] as const)(
		'redeems a %s authorization code sent to %s on the server (E1)',
		async (client, _redirect, redirectFrom) => {
			const redirectUri = redirectFrom(provisioning.clients[client].redirectUris) ?? ''
			const { code, codeVerifier, nonce } = await issueCode(client, redirectUri)
			const identity = await Effect.runPromise(
				identityProvider.redeemAuthorizationCode({
					client,
					redirectUri,
					code,
					codeVerifier,
					expectedNonce: nonce,
				}),
			)
			expect(identity).toEqual({ subject, email, emailVerified: true, firstName: null, lastName: null })
		},
	)

	it('refuses a code issued to one app when redeemed as a sibling app, and refuses a replay', async () => {
		const redirectUri = provisioning.clients.web.redirectUris[0] ?? ''
		const { code, codeVerifier, nonce } = await issueCode('web', redirectUri)
		const redeem = (client: BrowserClientKind) =>
			identityProvider.redeemAuthorizationCode({ client, redirectUri, code, codeVerifier, expectedNonce: nonce })
		expect(await Effect.runPromise(Effect.flip(redeem('desktop')))).toEqual(
			new LoginRejectedError({ reason: 'invalid_grant' }),
		)
		// A refused redemption does not consume the code, so the right client still redeems it once.
		expect((await Effect.runPromise(redeem('web'))).subject).toBe(subject)
		expect(await Effect.runPromise(Effect.flip(redeem('web')))).toEqual(
			new LoginRejectedError({ reason: 'invalid_grant' }),
		)
	})

	it.each([
		['cli', 'approved', async () => ({ session: (await session()).session })],
		['plugin', 'denied', async () => ({ deny: {} })],
	] as const)('completes a %s device login %s headlessly', { timeout: 60_000 }, async (client, decision, answer) => {
		const challenge = await Effect.runPromise(identityProvider.startDeviceAuthorization(client))
		expect(challenge.verificationUriComplete).toBe(
			`${issuer}/ui/v2/login/device?user_code=${encodeURIComponent(challenge.userCode)}`,
		)
		const poll = identityProvider.pollDeviceAuthorization({ client, deviceCode: challenge.deviceCode })
		expect(await Effect.runPromise(poll)).toEqual({ status: 'pending' })

		const request = await loginClientCall('oidc.v2.OIDCService', 'GetDeviceAuthorizationRequest', {
			userCode: challenge.userCode,
		})
		const deviceAuthorizationId = (request.json.deviceAuthorizationRequest as { id: string }).id
		const decided = await loginClientCall('oidc.v2.OIDCService', 'AuthorizeOrDenyDeviceAuthorization', {
			deviceAuthorizationId,
			...(await answer()),
		})
		expect(decided.status, JSON.stringify(decided.json)).toBe(200)

		await sleep(challenge.intervalSeconds + 1)
		if (decision === 'approved') {
			expect(await Effect.runPromise(poll)).toEqual({
				status: 'complete',
				identity: { subject, email, emailVerified: true, firstName: null, lastName: null },
			})
		} else {
			expect(await Effect.runPromise(Effect.flip(poll))).toEqual(
				new LoginRejectedError({ reason: 'access_denied' }),
			)
		}
	})

	it('ends every session, so a browser that kept one must enter the password again (P3-14)', async () => {
		// Given a browser whose Login UI cookie holds a session, which signs in without the password
		const redirectUri = provisioning.clients.web.redirectUris[0] ?? ''
		const kept = (await session()).session
		expect((await callbackWith('web', redirectUri, kept)).code).not.toBe('')

		// When the operator ends every provider session
		const ended = await Effect.runPromise(identityProvider.endAllSessions)

		// Then the kept session no longer completes a sign-in, and a second run finds nothing to end
		expect(ended).toBeGreaterThanOrEqual(1)
		expect((await callbackWith('web', redirectUri, kept)).code).toBe('')
		expect(await Effect.runPromise(identityProvider.endAllSessions)).toBe(0)
		// And the password still opens a new session
		expect((await callbackWith('web', redirectUri, (await session()).session)).code).not.toBe('')
	})
})
