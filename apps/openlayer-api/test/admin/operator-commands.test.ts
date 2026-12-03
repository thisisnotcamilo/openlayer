import { authEvents } from '@openlayer/db/tables/auth-events'
import { credentials } from '@openlayer/db/tables/credentials'
import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { users } from '@openlayer/db/tables/users'
import type { Identity } from '@openlayer/identity'
import { makeAuthenticator } from '@openlayer/identity/authenticate'
import { FakeIdentityProvider, mintCredential, seedIdentity } from '@openlayer/identity/testing'
import { Effect, Layer } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { makeAdmin, passwordLink, revokeAll } from '../../src/admin/operator-commands'
import { type PostgresDb, PostgresDbLive } from '../../src/effects/services/postgres/postgres-db.service'
import { testIdentityLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb, type TestDb } from '../utils/test-db'

await requireExternalTestServices()

let testDb: TestDb
let provider: FakeIdentityProvider

beforeEach(async () => {
	testDb = await createTestDb('openlayer_admin')
	provider = new FakeIdentityProvider()
})

afterEach(async () => {
	await testDb.cleanup()
})

const run = <A, E>(effect: Effect.Effect<A, E, never>) => Effect.runPromise(effect)
const operatorCommand = <A, E>(effect: Effect.Effect<A, E, Identity | PostgresDb>) =>
	run(effect.pipe(Effect.provide(Layer.mergeAll(PostgresDbLive(testDb.db), testIdentityLayer(testDb.db, provider)))))
const failureOf = <A, E>(effect: Effect.Effect<A, E, Identity | PostgresDb>) => operatorCommand(Effect.flip(effect))

const memberships = () =>
	testDb.db
		.select({
			userId: organizationMemberships.user_id,
			role: organizationMemberships.role,
			status: organizationMemberships.status,
		})
		.from(organizationMemberships)

describe('openlayer-admin make-admin', () => {
	it('bootstraps an invited administrator with a setup link, then changes nothing', async () => {
		// Given a fresh database
		// When the operator makes the first administrator
		const first = await operatorCommand(makeAdmin({ email: 'ada@example.test' }))

		// Then the person is an invited admin, and the setup link is the provider's
		expect(first.change).toBe('invited')
		expect(first.setupLink).toBe(provider.setupLinks[0]?.url)
		expect(await memberships()).toEqual([{ userId: first.userId, role: 'admin', status: 'invited' }])
		const events = await testDb.db.select({ event: authEvents.event }).from(authEvents)
		expect(events.map((row) => row.event).sort()).toEqual(['membership_changed', 'setup_link_issued'])

		// When the operator runs it again, for instance because the first link was lost
		const second = await operatorCommand(makeAdmin({ email: 'ada@example.test' }))

		// Then nothing changes in the directory, and the pending administrator gets a fresh link
		expect(second).toEqual({ userId: first.userId, change: 'unchanged', setupLink: provider.setupLinks[1]?.url })
		expect(second.setupLink).not.toBe(first.setupLink)
		expect(await memberships()).toEqual([{ userId: first.userId, role: 'admin', status: 'invited' }])
	})

	it('promotes a member and reactivates a deactivated one', async () => {
		// Given an active member and a deactivated member
		const { userIds } = await run(
			seedIdentity(testDb.db, {
				users: [{ email: 'grace@example.test' }, { email: 'linus@example.test' }],
				memberships: [
					{ user: 0, role: 'member' },
					{ user: 1, role: 'member', status: 'inactive' },
				],
			}),
		)
		const [graceId, linusId] = [userIds[0]!, userIds[1]!]

		// When the operator makes both administrators
		const grace = await operatorCommand(makeAdmin({ email: 'GRACE@example.test' }))
		const linus = await operatorCommand(makeAdmin({ email: 'linus@example.test' }))

		// Then both are active admins and neither gets a link they did not ask for
		expect([grace.change, grace.setupLink, linus.change, linus.setupLink]).toEqual([
			'promoted',
			null,
			'reactivated',
			null,
		])
		expect(await memberships()).toEqual(
			expect.arrayContaining([
				{ userId: graceId, role: 'admin', status: 'active' },
				{ userId: linusId, role: 'admin', status: 'active' },
			]),
		)
	})

	it('hands an active administrator who lost the password a link to set a new one, only when asked', async () => {
		// Given an active administrator
		await run(
			seedIdentity(testDb.db, {
				users: [{ email: 'ada@example.test' }],
				memberships: [{ user: 0, role: 'admin' }],
			}),
		)

		// When the operator runs make-admin with and without --password-link
		const plain = await operatorCommand(makeAdmin({ email: 'ada@example.test' }))
		const recovery = await operatorCommand(makeAdmin({ email: 'ada@example.test', passwordLink: true }))

		// Then only the asked-for run returns a link, the provider's password reset link
		expect([plain.change, plain.setupLink]).toEqual(['unchanged', null])
		expect(recovery.change).toBe('unchanged')
		expect(provider.setupLinks.map((link) => link.purpose)).toEqual(['password_reset'])
		expect(recovery.setupLink).toBe(provider.setupLinks[0]?.url)
	})

	it('hands any existing person a password link without changing their role, and refuses an unknown email', async () => {
		// Given a member who forgot their password
		const { userIds } = await run(
			seedIdentity(testDb.db, {
				users: [{ email: 'grace@example.test' }],
				memberships: [{ user: 0, role: 'member' }],
			}),
		)

		// When the operator asks for a password link for them, and for an unknown email
		const result = await operatorCommand(passwordLink({ email: 'Grace@Example.test' }))
		const unknown = await failureOf(passwordLink({ email: 'nobody@example.test' }))

		// Then the member gets the provider's password reset link and stays a member
		expect(result).toEqual({ userId: userIds[0], setupLink: provider.setupLinks[0]?.url })
		expect(provider.setupLinks.map((link) => link.purpose)).toEqual(['password_reset'])
		expect(await memberships()).toEqual([{ userId: userIds[0], role: 'member', status: 'active' }])
		expect(unknown.message).toBe('No user has the email nobody@example.test.')
	})

	it('refuses an email that is not an address, and matches an existing person whatever the case or spacing', async () => {
		// Given an existing administrator
		const first = await operatorCommand(makeAdmin({ email: 'ada@example.test' }))

		// When the operator passes a blank, malformed or quoted email, or the same email with a space and capitals
		const refusals = await Promise.all(
			['', '   ', '%@example.test', "ada@example.test' OR '1'='1", 'ada'].map(async (email) => [
				email,
				(await failureOf(makeAdmin({ email }))).message,
			]),
		)
		const again = await operatorCommand(makeAdmin({ email: ' Ada@Example.TEST ' }))

		// Then each malformed email is refused, and the spaced one is the same person: no second user
		expect(refusals).toEqual([
			['', 'The email "" is not an email address.'],
			['   ', 'The email "   " is not an email address.'],
			['%@example.test', 'The email "%@example.test" is not an email address.'],
			["ada@example.test' OR '1'='1", "The email \"ada@example.test' OR '1'='1\" is not an email address."],
			['ada', 'The email "ada" is not an email address.'],
		])
		expect(again.userId).toBe(first.userId)
		expect(await testDb.db.select({ email: users.email }).from(users)).toEqual([{ email: 'ada@example.test' }])
	})
})

describe('openlayer-admin revoke-all', () => {
	const accepted = async (credential: { headers: Record<string, string> }, edge: 'apiUser' | 'apiDaemon') =>
		(await run(
			makeAuthenticator(testDb.db).authenticate(edge, {
				bearerToken: credential.headers.authorization?.replace(/^Bearer /, '') ?? null,
				daemonToken: credential.headers['x-daemon-authorization'] ?? null,
				sessionCookie: null,
				originAllowed: false,
			}),
		)) !== null

	it('signs everyone out and stops every daemon, once, and lets people sign in again', async () => {
		// Given two people, each signed in with a session, an access token and a daemon, as a restored
		// database holds them, and each browser still holding its identity provider session
		const {
			userIds: [ada, grace],
		} = await run(
			seedIdentity(testDb.db, {
				users: [{ email: 'ada@example.test' }, { email: 'grace@example.test' }],
				memberships: [{ user: 0, role: 'admin' }, { user: 1 }],
			}),
		)
		const mint = (input: Parameters<typeof mintCredential>[1]) => run(mintCredential(testDb.db, input))
		const users = [
			await mint({ kind: 'session', userId: ada! }),
			await mint({ kind: 'session', userId: grace! }),
			await mint({ kind: 'personal_access_token', userId: grace! }),
		]
		const daemons = [
			await mint({ kind: 'daemon', userId: ada!, hostId: 'host-1' }),
			await mint({ kind: 'daemon', userId: grace!, hostId: 'host-mac' }),
		]
		for (const credential of users) expect(await accepted(credential, 'apiUser')).toBe(true)
		for (const credential of daemons) expect(await accepted(credential, 'apiDaemon')).toBe(true)
		const live = (await testDb.db.select().from(credentials)).filter((row) => row.revoked_at === null).length
		provider.liveSessions = 2

		// When the operator runs revoke-all
		const revoked = await operatorCommand(revokeAll())

		// Then no session, access token or daemon credential is accepted any more, every live credential
		// was revoked, no provider session is left to sign a browser back in without a password, and a
		// second run finds nothing left to revoke
		for (const credential of users) expect(await accepted(credential, 'apiUser')).toBe(false)
		for (const credential of daemons) expect(await accepted(credential, 'apiDaemon')).toBe(false)
		expect(revoked).toEqual({ credentials: live, identityProviderSessions: 2 })
		expect(provider.liveSessions).toBe(0)
		expect(await operatorCommand(revokeAll())).toEqual({ credentials: 0, identityProviderSessions: 0 })

		// And a person who signs in afterwards can work and relaunch a daemon
		const fresh = await mint({ kind: 'daemon', userId: ada!, hostId: 'host-1' })
		expect(await accepted(fresh, 'apiDaemon')).toBe(true)
	})
})
