import { randomUUID } from 'node:crypto'

import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { makeIdentity } from '@openlayer/identity'
import { FakeIdentityProvider, seedIdentity } from '@openlayer/identity/testing'
import { call, isDefinedError } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createAdminInvitationProcedure as liveCreateAdminInvitationProcedure } from '../../src/orpc/api/auth/admin/invitations-create.effect'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

let cleanupTestDb: (() => Promise<void>) | undefined
let db: PostgresJsDatabase

beforeAll(async () => {
	const testDb = await createTestDb('invitations_create')
	cleanupTestDb = testDb.cleanup
	db = testDb.db
}, 60000)

afterAll(async () => {
	await cleanupTestDb?.()
}, 30000)

/** One admin, plus the given people and their membership status. */
async function seedMembers(people: ReadonlyArray<{ email: string; status: 'active' | 'invited' }> = []) {
	const {
		userIds: [adminUserId, ...personUserIds],
	} = await Effect.runPromise(
		seedIdentity(db, {
			users: [{}, ...people.map(({ email }) => ({ email }))],
			memberships: [
				{ user: 0, role: 'admin' },
				...people.map(({ status }, index) => ({ user: index + 1, status })),
			],
		}),
	)
	if (!adminUserId) throw new Error('identity seed returned no rows')
	return { adminUserId, personUserIds }
}

function makeAdminContext(adminUserId: string) {
	return createMockApiContext({
		auth: createMockApiAuth({
			userId: adminUserId,
			role: 'admin',
			via: 'session',
			credentialId: randomUUID(),
		}),
		services: { db },
	})
}

function bindProcedure(options: { identityProvider?: FakeIdentityProvider }) {
	const runtime = createRuntimeWithTestPostgresLayer(db, {
		identityProvider: options.identityProvider,
	})
	return bindProcedureToRuntime(liveCreateAdminInvitationProcedure, runtime)
}

describe('api/auth/admin/invitations/create', () => {
	test('Successfully creates an invitation', async () => {
		const { adminUserId } = await seedMembers()
		const provider = new FakeIdentityProvider()

		const result = await call(
			bindProcedure({ identityProvider: provider }),
			{ email: 'newuser@example.com' },
			{ context: makeAdminContext(adminUserId) },
		)

		expect(result.invitation.email).toBe('newuser@example.com')
		expect(result.invitation.state).toBe('pending')
		// The new person exists at the provider and the admin gets the link that lets them set a password
		expect(provider.ensuredUsers).toEqual([{ email: 'newuser@example.com', subject: expect.any(String) }])
		expect(provider.setupLinks).toEqual([
			{ subject: provider.ensuredUsers[0]?.subject, purpose: 'invite', url: result.setupLink },
		])
	})

	test('Returns ALREADY_INVITED when email already has pending invitation', async () => {
		const targetEmail = `invited-${randomUUID()}@example.com`
		const { adminUserId } = await seedMembers([{ email: targetEmail, status: 'invited' }])

		try {
			await call(bindProcedure({}), { email: targetEmail }, { context: makeAdminContext(adminUserId) })
			expect.unreachable('Should have thrown ALREADY_INVITED')
		} catch (err) {
			const error = err as any
			expect(isDefinedError(error)).toBe(true)
			expect(error.code).toBe('ALREADY_INVITED')
			expect(error.data.message).toContain('already has an open invitation')
		}
	})

	test('Returns ALREADY_A_MEMBER when the email belongs to a member', async () => {
		const targetEmail = `member-${randomUUID()}@example.com`
		const { adminUserId } = await seedMembers([{ email: targetEmail, status: 'active' }])

		try {
			await call(
				bindProcedure({}),
				{ email: targetEmail.toUpperCase() },
				{ context: makeAdminContext(adminUserId) },
			)
			expect.unreachable('Should have thrown ALREADY_A_MEMBER')
		} catch (err) {
			const error = err as any
			expect(isDefinedError(error)).toBe(true)
			expect(error.code).toBe('ALREADY_A_MEMBER')
			expect(error.data.message).toContain('already a member')
		}
	})

	test('Allows invitation when previous invitation was revoked', async () => {
		const targetEmail = `revoked-${randomUUID()}@example.com`
		const { adminUserId, personUserIds } = await seedMembers([{ email: targetEmail, status: 'invited' }])
		const [invitation] = await db
			.select({ id: organizationMemberships.id })
			.from(organizationMemberships)
			.where(eq(organizationMemberships.user_id, personUserIds[0] ?? ''))
		if (!invitation) throw new Error('invitation seed returned no row')
		const revoked = await Effect.runPromise(
			makeIdentity({ db, identityProvider: new FakeIdentityProvider() }).directory.change(
				{
					kind: 'member',
					principal: {
						kind: 'user',
						via: 'session',
						credentialId: randomUUID(),
						userId: adminUserId,
						role: 'admin',
					},
				},
				{ type: 'revokeInvitation', membershipId: invitation.id },
			),
		)
		expect(revoked.ok).toBe(true)

		const result = await call(bindProcedure({}), { email: targetEmail }, { context: makeAdminContext(adminUserId) })

		expect(result.invitation.email).toBe(targetEmail)
		expect(result.invitation.state).toBe('pending')
	})

	test('invites past three members and pending invitations because seats are not capped', async () => {
		// Given three active members and one pending invitation
		const { adminUserId } = await seedMembers([
			{ email: `second-${randomUUID()}@example.com`, status: 'active' },
			{ email: `third-${randomUUID()}@example.com`, status: 'active' },
			{ email: `pending-${randomUUID()}@example.com`, status: 'invited' },
		])

		// When an admin invites another member, then the invitation is created
		const result = await call(
			bindProcedure({}),
			{ email: 'fifth@example.com' },
			{ context: makeAdminContext(adminUserId) },
		)

		expect(result.invitation.email).toBe('fifth@example.com')
	})
})
