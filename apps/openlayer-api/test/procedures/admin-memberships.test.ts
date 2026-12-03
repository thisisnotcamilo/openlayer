import { randomUUID } from 'node:crypto'

import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import type { OrganizationRole } from '@openlayer/identity'
import { FakeIdentityProvider, seedIdentity } from '@openlayer/identity/testing'
import { call } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import type { AuthContext } from '../../src/auth/context'
import { listAdminInvitationsProcedure } from '../../src/orpc/api/auth/admin/invitations-list'
import { revokeAdminInvitationProcedure as liveRevoke } from '../../src/orpc/api/auth/admin/invitations-revoke.effect'
import { adminDeactivateUserProcedure as liveDeactivate } from '../../src/orpc/api/auth/admin/users-deactivate.effect'
import { listAdminUsersProcedure } from '../../src/orpc/api/auth/admin/users-list'
import { adminReactivateUserProcedure as liveReactivate } from '../../src/orpc/api/auth/admin/users-reactivate.effect'
import { adminRemoveUserProcedure as liveRemove } from '../../src/orpc/api/auth/admin/users-remove.effect'
import { adminUpdateUserRoleProcedure as liveUpdateRole } from '../../src/orpc/api/auth/admin/users-update-role.effect'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

let cleanupTestDb: (() => Promise<void>) | undefined
let db: PostgresJsDatabase
const provider = new FakeIdentityProvider()
let procedures: {
	deactivate: typeof liveDeactivate
	reactivate: typeof liveReactivate
	remove: typeof liveRemove
	updateRole: typeof liveUpdateRole
	revoke: typeof liveRevoke
}

// Membership rules count the admins of the one team on a server, so each test starts from an empty server.
beforeEach(async () => {
	const testDb = await createTestDb('admin_memberships')
	cleanupTestDb = testDb.cleanup
	db = testDb.db
	const runtime = createRuntimeWithTestPostgresLayer(db, { identityProvider: provider })
	procedures = {
		deactivate: bindProcedureToRuntime(liveDeactivate, runtime),
		reactivate: bindProcedureToRuntime(liveReactivate, runtime),
		remove: bindProcedureToRuntime(liveRemove, runtime),
		updateRole: bindProcedureToRuntime(liveUpdateRole, runtime),
		revoke: bindProcedureToRuntime(liveRevoke, runtime),
	}
}, 60000)

afterEach(async () => {
	await cleanupTestDb?.()
}, 30000)

type Person = { role?: OrganizationRole; status?: 'active' | 'inactive' | 'invited' }

/** The team's people; the first is the acting admin. */
async function seedMembers(people: ReadonlyArray<Person>) {
	return Effect.runPromise(
		seedIdentity(db, {
			users: people.map(() => ({})),
			memberships: people.map((person, index) => ({ user: index, ...person })),
		}),
	)
}

function sessionOf(userId: string): AuthContext {
	return createMockApiAuth({
		userId,
		role: 'admin',
		via: 'session',
		credentialId: randomUUID(),
	})
}

const contextOf = (auth: AuthContext) => ({
	context: createMockApiContext({ auth, services: { db } }),
})

async function membershipOf(userId: string) {
	const [row] = await db
		.select({ role: organizationMemberships.role, status: organizationMemberships.status })
		.from(organizationMemberships)
		.where(eq(organizationMemberships.user_id, userId))
	return row ?? null
}

describe('admin membership changes map each policy refusal to the contract error', () => {
	test('deactivate', async () => {
		// Given a team with an admin and two members, one of them inactive
		const {
			userIds: [adminId = '', memberId = '', inactiveId = ''],
		} = await seedMembers([{ role: 'admin' }, {}, { status: 'inactive' }])
		const admin = contextOf(sessionOf(adminId))

		// When the admin deactivates themselves, a stranger, an inactive member and an active member
		// Then each refusal has its contract error and the active member becomes inactive
		await expect(call(procedures.deactivate, { userId: adminId }, admin)).rejects.toMatchObject({
			code: 'CANNOT_DEACTIVATE_SELF',
		})
		await expect(call(procedures.deactivate, { userId: 'user_stranger' }, admin)).rejects.toMatchObject({
			code: 'USER_NOT_FOUND',
		})
		await expect(call(procedures.deactivate, { userId: inactiveId }, admin)).rejects.toMatchObject({
			code: 'INVALID_STATE',
		})
		expect(await call(procedures.deactivate, { userId: memberId }, admin)).toEqual({ success: true })
		expect(await membershipOf(memberId)).toEqual({ role: 'member', status: 'inactive' })
	})

	test('deactivate, remove and demote refuse a caller who lost the admin membership after authenticating', async () => {
		// Given a team whose only active admin is not the caller, as when the caller lost
		// their membership after authenticating
		const {
			userIds: [onlyAdminId = ''],
		} = await seedMembers([{ role: 'admin' }])
		const formerAdmin = contextOf(sessionOf(`user_former_${randomUUID()}`))

		// When the caller deactivates, removes or demotes that admin
		// Then each is refused because the caller no longer administers, and the admin is untouched
		await expect(call(procedures.deactivate, { userId: onlyAdminId }, formerAdmin)).rejects.toMatchObject({
			code: 'FORBIDDEN',
		})
		await expect(call(procedures.remove, { userId: onlyAdminId }, formerAdmin)).rejects.toMatchObject({
			code: 'FORBIDDEN',
		})
		await expect(
			call(procedures.updateRole, { userId: onlyAdminId, roleSlug: 'member' }, formerAdmin),
		).rejects.toMatchObject({ code: 'FORBIDDEN' })
		expect(await membershipOf(onlyAdminId)).toEqual({ role: 'admin', status: 'active' })
	})

	test('reactivate', async () => {
		// Given a team with an active and an inactive member
		const {
			userIds: [adminId = '', activeId = '', inactiveId = ''],
		} = await seedMembers([{ role: 'admin' }, {}, { status: 'inactive' }])
		const admin = contextOf(sessionOf(adminId))

		// When the admin reactivates a stranger, the active member and the inactive member
		// Then only the inactive member is reactivated
		await expect(call(procedures.reactivate, { userId: 'user_stranger' }, admin)).rejects.toMatchObject({
			code: 'USER_NOT_FOUND',
		})
		await expect(call(procedures.reactivate, { userId: activeId }, admin)).rejects.toMatchObject({
			code: 'INVALID_STATE',
		})
		expect(await call(procedures.reactivate, { userId: inactiveId }, admin)).toEqual({ success: true })
		expect(await membershipOf(inactiveId)).toEqual({ role: 'member', status: 'active' })
	})

	test('remove', async () => {
		// Given a team with an admin, a member and an invitee
		const {
			userIds: [adminId = '', memberId = '', inviteeId = ''],
		} = await seedMembers([{ role: 'admin' }, {}, { status: 'invited' }])
		const admin = contextOf(sessionOf(adminId))

		// When the admin removes themselves, the invitee and the member
		// Then an invitee is not a member to remove, and the member's membership is gone
		await expect(call(procedures.remove, { userId: adminId }, admin)).rejects.toMatchObject({
			code: 'CANNOT_REMOVE_SELF',
		})
		await expect(call(procedures.remove, { userId: inviteeId }, admin)).rejects.toMatchObject({
			code: 'USER_NOT_FOUND',
		})
		expect(await call(procedures.remove, { userId: memberId }, admin)).toEqual({ success: true })
		expect(await membershipOf(memberId)).toBeNull()
	})

	test('an admin who saves their own role as admin changes nothing and succeeds', async () => {
		// Given a team with an admin
		const {
			userIds: [adminId = ''],
		} = await seedMembers([{ role: 'admin' }])
		const admin = contextOf(sessionOf(adminId))

		// When the admin saves their own role unchanged
		const result = await call(procedures.updateRole, { userId: adminId, roleSlug: 'admin' }, admin)

		// Then the call succeeds as before the identity rewrite, and the admin stays an admin
		expect(result).toEqual({ success: true })
		expect(await membershipOf(adminId)).toEqual({ role: 'admin', status: 'active' })
	})

	test('updateRole', async () => {
		// Given a team with an admin and a member
		const {
			userIds: [adminId = '', memberId = ''],
		} = await seedMembers([{ role: 'admin' }, {}])
		const admin = contextOf(sessionOf(adminId))

		// When the admin demotes themselves, changes a stranger and promotes the member
		// Then the member becomes an admin
		await expect(call(procedures.updateRole, { userId: adminId, roleSlug: 'member' }, admin)).rejects.toMatchObject(
			{ code: 'CANNOT_DEMOTE_SELF' },
		)
		await expect(
			call(procedures.updateRole, { userId: 'user_stranger', roleSlug: 'admin' }, admin),
		).rejects.toMatchObject({ code: 'USER_NOT_FOUND' })
		expect(await call(procedures.updateRole, { userId: memberId, roleSlug: 'admin' }, admin)).toEqual({
			success: true,
		})
		expect(await membershipOf(memberId)).toEqual({ role: 'admin', status: 'active' })
	})
})

describe('invitation lists and revocation', () => {
	async function invitationIdOf(userId: string) {
		const [row] = await db
			.select({ id: organizationMemberships.id })
			.from(organizationMemberships)
			.where(eq(organizationMemberships.user_id, userId))
		if (!row) throw new Error('no membership row')
		return row.id
	}

	test('admins see open invitations, with expired ones marked, and members only in the users list', async () => {
		// Given a team with an admin, an inactive member, an open invitation and an expired one
		const {
			userIds: [adminId = '', inactiveId = '', openInviteeId = '', expiredInviteeId = ''],
		} = await seedMembers([{ role: 'admin' }, { status: 'inactive' }, { status: 'invited' }, { status: 'invited' }])
		await db
			.update(organizationMemberships)
			.set({ invitation_expires_at: Date.now() - 1000 })
			.where(eq(organizationMemberships.id, await invitationIdOf(expiredInviteeId)))
		const admin = contextOf(sessionOf(adminId))

		// When the admin lists users and invitations
		const users = await call(listAdminUsersProcedure, {}, admin)
		const invitations = await call(listAdminInvitationsProcedure, {}, admin)

		// Then members appear with their status, and invitees appear as invitations
		expect(users.users.map(({ id, role, status }) => ({ id, role, status }))).toEqual([
			{ id: adminId, role: 'admin', status: 'active' },
			{ id: inactiveId, role: 'member', status: 'inactive' },
		])
		expect(invitations.invitations.map(({ id, state }) => ({ id, state }))).toEqual([
			{ id: await invitationIdOf(openInviteeId), state: 'pending' },
			{ id: await invitationIdOf(expiredInviteeId), state: 'expired' },
		])
	})

	test('revoke removes an open invitation and refuses an unknown one', async () => {
		// Given an admin and an open invitation
		const {
			userIds: [adminId = '', inviteeId = ''],
		} = await seedMembers([{ role: 'admin' }, { status: 'invited' }])
		const admin = contextOf(sessionOf(adminId))

		// When the admin revokes an invitation that does not exist, then the open one
		await expect(call(procedures.revoke, { invitationId: randomUUID() }, admin)).rejects.toMatchObject({
			code: 'INVITATION_NOT_FOUND',
		})
		expect(await call(procedures.revoke, { invitationId: await invitationIdOf(inviteeId) }, admin)).toEqual({
			success: true,
		})

		// Then the invitation is gone
		expect(await membershipOf(inviteeId)).toBeNull()
	})
})
