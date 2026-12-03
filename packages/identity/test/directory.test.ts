import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { users } from '@openlayer/db/tables/users'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { edgeRequestFromHeaders, makeAuthenticator } from '../src/authenticate'
import { type Actor, makeIdentity, type OrganizationPrincipal } from '../src/index'
import { FakeIdentityProvider, mintCredential, seedIdentity } from '../src/testing'
import { createIdentityTestDatabase, type IdentityTestDatabase } from './test-database'

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

let database: IdentityTestDatabase

beforeAll(async () => {
	database = await createIdentityTestDatabase()
}, 60_000)

afterAll(() => database?.cleanup())

const adminActor = (userId: string, role: OrganizationPrincipal['role'] = 'admin'): Actor => ({
	kind: 'member',
	principal: { kind: 'user', via: 'session', credentialId: '00000000-0000-7000-8000-000000000000', userId, role },
})

const authenticateUser = (headers: Record<string, string>) =>
	run(makeAuthenticator(database.db).authenticate('apiUser', edgeRequestFromHeaders(new Headers(headers), new Set())))

/** The server is one team, so each scenario starts from a team holding only its own people. */
async function teamWith(admins: number, members: number) {
	await database.db.delete(organizationMemberships)
	const users = [...Array.from({ length: admins }, () => ({})), ...Array.from({ length: members }, () => ({}))]
	return run(
		seedIdentity(database.db, {
			users,
			memberships: users.map((_, index) => ({
				user: index,
				role: index < admins ? ('admin' as const) : ('member' as const),
			})),
		}),
	)
}

describe('directory', () => {
	it('keeps one administrator when two administrators demote each other at the same time', async () => {
		// Given a team with exactly two administrators
		const { userIds } = await teamWith(2, 0)
		const [first, second] = userIds as [string, string]
		// When each demotes the other, on separate connections
		const demote = (actorId: string, targetId: string) =>
			run(
				makeIdentity({ db: database.connect(), identityProvider: new FakeIdentityProvider() }).directory.change(
					adminActor(actorId),
					{ type: 'changeRole', userId: targetId, role: 'member' },
				),
			)
		const results = await Promise.all([demote(first, second), demote(second, first)])
		// Then exactly one demotion lands: the other actor is no longer an admin, and one administrator remains
		expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, refusal: 'not_admin' }])
		const admins = await run(
			makeIdentity({ db: database.db, identityProvider: new FakeIdentityProvider() }).directory.listMembers({
				statuses: ['active'],
				administratorsOnly: true,
			}),
		)
		expect(admins).toHaveLength(1)
	})

	it('invites a new person: provider account, setup link, and an invitation only they can accept', async () => {
		const { userIds } = await teamWith(1, 0)
		const provider = new FakeIdentityProvider()
		const identity = makeIdentity({ db: database.db, identityProvider: provider })
		const invited = await run(
			identity.directory.change(adminActor(userIds[0]!), {
				type: 'invite',
				email: 'New.Person@Example.test',
				role: 'member',
				expiresInDays: 7,
			}),
		)
		if (!invited.ok || !invited.member) throw new Error('invite failed')
		expect(provider.ensuredUsers).toEqual([{ email: 'New.Person@Example.test', subject: expect.any(String) }])
		expect(invited.setupLink).toBe(provider.setupLinks.at(-1)?.url)
		expect(provider.setupLinks.at(-1)?.purpose).toBe('invite')
		expect(invited.member).toMatchObject({ status: 'invited', role: 'member', invitationExpired: false })
		const inviteeId = invited.member.user.id
		expect(inviteeId).toMatch(/^user_/)

		const accept = { type: 'acceptInvitation', membershipId: invited.member.membershipId } as const
		expect(await run(identity.directory.change({ kind: 'user', userId: userIds[0]! }, accept))).toEqual({
			ok: false,
			refusal: 'not_invitee',
		})
		expect(await run(identity.directory.change({ kind: 'user', userId: inviteeId }, accept))).toMatchObject({
			ok: true,
			member: { status: 'active' },
		})
		expect(await run(identity.directory.getMember({ userId: inviteeId }))).toMatchObject({
			status: 'active',
			role: 'member',
		})
	})

	it('converges when the provider fails during an invitation and the admin retries', async () => {
		const { userIds } = await teamWith(1, 0)
		const provider = new FakeIdentityProvider()
		const identity = makeIdentity({ db: database.db, identityProvider: provider })
		const invite = { type: 'invite', email: 'retry@example.test', role: 'member', expiresInDays: 7 } as const
		provider.failNextCall()
		const failed = await run(Effect.flip(identity.directory.change(adminActor(userIds[0]!), invite)))
		expect(failed._tag).toBe('IdentityProviderUnavailableError')
		const retried = await run(identity.directory.change(adminActor(userIds[0]!), invite))
		expect(retried).toMatchObject({ ok: true, setupLink: expect.any(String) })
		const rows = await database.db
			.select({ subject: users.idp_subject })
			.from(users)
			.where(eq(users.email, 'retry@example.test'))
		expect(rows).toEqual([{ subject: provider.ensuredUsers[0]?.subject }])
		expect(await run(identity.directory.change(adminActor(userIds[0]!), invite))).toEqual({
			ok: false,
			refusal: 'already_member',
		})
	})

	it("ends a deactivated member's credentials, and reactivation does not bring them back", async () => {
		// Given a member with a session and a personal access token
		const { userIds } = await teamWith(1, 1)
		const [adminId, memberId] = userIds as [string, string]
		const session = await run(mintCredential(database.db, { kind: 'session', userId: memberId }))
		const pat = await run(mintCredential(database.db, { kind: 'personal_access_token', userId: memberId }))
		expect(await authenticateUser(pat.headers)).not.toBeNull()
		const identity = makeIdentity({ db: database.db, identityProvider: new FakeIdentityProvider() })
		// When an admin deactivates them
		expect(
			await run(
				identity.directory.change(adminActor(adminId), {
					type: 'deactivate',
					userId: memberId,
				}),
			),
		).toMatchObject({ ok: true })
		// Then neither credential authenticates, and reactivation does not revive them
		expect(await authenticateUser(session.headers)).toBeNull()
		expect(await authenticateUser(pat.headers)).toBeNull()
		expect(
			await run(
				identity.directory.change(adminActor(adminId), {
					type: 'reactivate',
					userId: memberId,
				}),
			),
		).toMatchObject({ ok: true })
		expect(await authenticateUser(session.headers)).toBeNull()
		expect(await authenticateUser(pat.headers)).toBeNull()
	})

	it('issues a password reset link to the operator for any existing user', async () => {
		const { userIds } = await teamWith(1, 1)
		const provider = new FakeIdentityProvider()
		const identity = makeIdentity({ db: database.db, identityProvider: provider })
		const operator = { kind: 'operator', reason: 'forgotten password' } as const
		expect(await run(identity.directory.issuePasswordResetLink({ actor: operator, userId: 'user_missing' }))).toBe(
			'not_found',
		)
		const link = await run(identity.directory.issuePasswordResetLink({ actor: operator, userId: userIds[1]! }))
		expect(link).toEqual({ url: provider.setupLinks.at(-1)?.url })
		expect(provider.setupLinks.at(-1)).toMatchObject({
			subject: `subject-${userIds[1]}`,
			purpose: 'password_reset',
		})
	})

	it('disables a user everywhere: credentials end and provider login is blocked', async () => {
		const { userIds } = await teamWith(1, 1)
		const memberId = userIds[1]!
		const session = await run(mintCredential(database.db, { kind: 'session', userId: memberId }))
		const provider = new FakeIdentityProvider()
		await run(
			makeIdentity({ db: database.db, identityProvider: provider }).directory.disableUser({
				actor: { kind: 'operator', reason: 'offboarding' },
				userId: memberId,
			}),
		)
		expect(await authenticateUser(session.headers)).toBeNull()
		expect(provider.loginEnabledChanges).toEqual([{ subject: `subject-${memberId}`, enabled: false }])
	})
})
