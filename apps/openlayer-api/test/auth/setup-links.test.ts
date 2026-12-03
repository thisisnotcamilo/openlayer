import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import type { FakeIdentityProvider } from '@openlayer/identity/testing'
import { mintCredential, seedIdentity } from '@openlayer/identity/testing'
import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
} from '@openlayer/test-fixtures/external-test-services'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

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

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

describe('setup and password links an admin can obtain', () => {
	let testDb: TestDb | undefined
	let fetchApp: ((request: Request) => Response | Promise<Response>) | undefined
	let adminA: Record<string, string> = {}

	const provider = () => {
		if (!fake.identityProvider) throw new Error('the identity provider mock was not loaded')
		return fake.identityProvider
	}

	const post = async (path: string, body: unknown, headers: Record<string, string>) => {
		if (!fetchApp) throw new Error('app not initialized')
		const response = await fetchApp(
			new Request(`http://setup-links.test/rpc/api/v1/${path}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(body),
			}),
		)
		const text = await response.text()
		const json = response.headers.get('content-type')?.includes('json')
		return { status: response.status, body: json ? JSON.parse(text) : text }
	}

	const sessionOf = async (userId: string) =>
		(await run(mintCredential(testDb!.db, { kind: 'session', userId }))).headers

	beforeAll(async () => {
		testDb = await createTestDb('setup_links')
		const databaseUrl = formatPostgresDatabaseUrl(getExternalTestServicesConfig(), testDb.databaseName)
		process.env.DATABASE_URL = databaseUrl
		process.env.DURABLE_STREAMS_ORIGIN ??= 'http://durable-streams.setup-links.test'
		process.env.APP_ORIGIN ??= 'https://app.setup-links.test'

		const seeded = await run(
			seedIdentity(testDb.db, {
				users: [{ email: 'admin-a@setup-links.test' }],
				memberships: [{ user: 0, role: 'admin' }],
			}),
		)
		adminA = await sessionOf(seeded.userIds[0] ?? '')

		const { app } = await import('../../src/app')
		fetchApp = (request) => app.fetch(request)
	}, 60_000)

	afterAll(async () => {
		const { appRuntime } = await import('../../src/effects/app-runtime')
		await appRuntime.dispose()
		await testDb?.cleanup()
	}, 30_000)

	it('replaces a lost, revoked or expired setup link for a person who never signed in', async () => {
		// Given a new person whose invitation link the admin lost
		const first = await post('auth/admin/invitations/create', { email: 'new-hire@setup-links.test' }, adminA)
		expect(first.status).toBe(200)
		expect(first.body.setupLink).toEqual(expect.any(String))
		const invitationId: string = first.body.invitation.id

		// When the admin asks for a new setup link
		const reissued = await post('auth/admin/invitations/reissueSetupLink', { invitationId }, adminA)

		// Then a fresh invite link comes back
		expect(reissued.status).toBe(200)
		expect(reissued.body.setupLink).toEqual(expect.any(String))
		expect(reissued.body.setupLink).not.toBe(first.body.setupLink)
		expect(provider().setupLinks.at(-1)).toMatchObject({ purpose: 'invite', url: reissued.body.setupLink })

		// When the admin revokes the invitation and invites the person again
		expect((await post('auth/admin/invitations/revoke', { invitationId }, adminA)).status).toBe(200)
		const again = await post('auth/admin/invitations/create', { email: 'new-hire@setup-links.test' }, adminA)

		// Then the new invitation carries a new setup link
		expect(again.status).toBe(200)
		expect(again.body.setupLink).toEqual(expect.any(String))

		// When the invitation expires and the admin invites the person again
		await testDb!.db
			.update(organizationMemberships)
			.set({ invitation_expires_at: Date.now() - 1000 })
			.where(eq(organizationMemberships.id, again.body.invitation.id))
		const renewed = await post('auth/admin/invitations/create', { email: 'new-hire@setup-links.test' }, adminA)

		// Then the renewed invitation carries a new setup link
		expect(renewed.status).toBe(200)
		expect(renewed.body.setupLink).toEqual(expect.any(String))
		expect(provider().setupLinks.filter((link) => link.purpose === 'password_reset')).toEqual([])
	})

	it('refuses a new setup link once the invitee has signed in', async () => {
		// Given an invitee who already signed in once
		const invited = await post('auth/admin/invitations/create', { email: 'signed-in@setup-links.test' }, adminA)
		expect(invited.status).toBe(200)
		const [membership] = await testDb!.db
			.select({ userId: organizationMemberships.user_id })
			.from(organizationMemberships)
			.where(eq(organizationMemberships.id, invited.body.invitation.id))
		await sessionOf(membership?.userId ?? '')
		const linksBefore = provider().setupLinks.length

		// When the admin asks for a new setup link
		const reissue = await post(
			'auth/admin/invitations/reissueSetupLink',
			{ invitationId: invited.body.invitation.id },
			adminA,
		)

		// Then the request is refused, so only the operator can reset that person's password
		expect(reissue.status).toBe(409)
		expect(reissue.body.code).toBe('SETUP_LINK_UNAVAILABLE')
		expect(provider().setupLinks.length).toBe(linksBefore)
	})
})
