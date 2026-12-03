import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createElectricTestContext, createTestUser, type ElectricTestContext, waitForItem } from './fixtures'

const CI = !!process.env.CI

/**
 * Sync v2 Task Organization ACL Tests
 *
 * These tests verify that the /v2/task-organization-acls endpoint exposes
 * team-wide read visibility: any member can see all
 * task-organization-acl entries, without ACL gating.
 *
 * v2 sends no row filter, in contrast to v1, which applies user-centric ACL filtering.
 */
describe.skipIf(CI)('/v2/task-organization-acls sync tests', () => {
	let ctx: ElectricTestContext

	beforeAll(async () => {
		ctx = await createElectricTestContext()
	})

	afterAll(async () => {
		await ctx.shutdown()
	})

	// =========================================================================
	// Section A: Team-Wide Visibility
	// =========================================================================
	describe('Section A: Team-Wide Visibility', () => {
		test('A1: Org ACL entry syncs to owning user via v2', async () => {
			const testId = randomUUID().slice(0, 8)
			const owner = createTestUser(`v2_toacl_a1_owner_${testId}`)

			const server = ctx.createProxyServer({
				user: owner,
				key: `v2_toacl_a1_${testId}`,
			})

			const aclCollection = await ctx.createTaskOrgAclV2Collection({ server })

			const task = await ctx.seedTask({
				name: `V2 TOAcl A1 Task ${testId}`,
				resource_owner_user_id: owner.userId,
				created_by: owner.userId,
			})

			const acl = await ctx.seedTaskOrganizationAcl({
				task_id: task.id,
				resource_owner_user_id: owner.userId,
				permission_level: 'read',
				granted_by: owner.userId,
			})

			await waitForItem(aclCollection, acl.id, { timeout: 10_000 })
			expect(aclCollection.has(acl.id)).toBe(true)
		})

		test('A2: Member sees another member org ACL entry in v2 without ACL gating', async () => {
			const testId = randomUUID().slice(0, 8)
			const owner = createTestUser(`v2_toacl_a2_owner_${testId}`)
			const member = createTestUser(`v2_toacl_a2_member_${testId}`)

			// Member's v2 proxy server - no ACL for member
			const memberServer = ctx.createProxyServer({
				user: member,
				key: `v2_toacl_a2_member_${testId}`,
			})

			const memberAclCollection = await ctx.createTaskOrgAclV2Collection({ server: memberServer })

			const task = await ctx.seedTask({
				name: `V2 TOAcl A2 Task ${testId}`,
				resource_owner_user_id: owner.userId,
				created_by: owner.userId,
			})

			const acl = await ctx.seedTaskOrganizationAcl({
				task_id: task.id,
				resource_owner_user_id: owner.userId,
				permission_level: 'read',
				granted_by: owner.userId,
			})

			// v2: member should see the ACL entry even without being the resource owner
			await waitForItem(memberAclCollection, acl.id, { timeout: 10_000 })
			expect(memberAclCollection.has(acl.id)).toBe(true)
		})

		test('A4: All org ACL entries are visible to any org member via v2', async () => {
			const testId = randomUUID().slice(0, 8)
			const userA = createTestUser(`v2_toacl_a4_userA_${testId}`)
			const userB = createTestUser(`v2_toacl_a4_userB_${testId}`)

			const serverA = ctx.createProxyServer({
				user: userA,
				key: `v2_toacl_a4_userA_${testId}`,
			})
			const serverB = ctx.createProxyServer({
				user: userB,
				key: `v2_toacl_a4_userB_${testId}`,
			})

			const [collectionA, collectionB] = await Promise.all([
				ctx.createTaskOrgAclV2Collection({ server: serverA }),
				ctx.createTaskOrgAclV2Collection({ server: serverB }),
			])

			const taskA = await ctx.seedTask({
				name: `V2 TOAcl A4 UserA Task ${testId}`,
				resource_owner_user_id: userA.userId,
				created_by: userA.userId,
			})
			const taskB = await ctx.seedTask({
				name: `V2 TOAcl A4 UserB Task ${testId}`,
				resource_owner_user_id: userB.userId,
				created_by: userB.userId,
			})

			const aclA = await ctx.seedTaskOrganizationAcl({
				task_id: taskA.id,
				resource_owner_user_id: userA.userId,
				permission_level: 'read',
				granted_by: userA.userId,
			})
			const aclB = await ctx.seedTaskOrganizationAcl({
				task_id: taskB.id,
				resource_owner_user_id: userB.userId,
				permission_level: 'read',
				granted_by: userB.userId,
			})

			// Both collections should see both ACL entries
			await waitForItem(collectionA, aclA.id, { timeout: 10_000 })
			await waitForItem(collectionA, aclB.id, { timeout: 10_000 })
			await waitForItem(collectionB, aclA.id, { timeout: 10_000 })
			await waitForItem(collectionB, aclB.id, { timeout: 10_000 })

			expect(collectionA.has(aclA.id)).toBe(true)
			expect(collectionA.has(aclB.id)).toBe(true)
			expect(collectionB.has(aclA.id)).toBe(true)
			expect(collectionB.has(aclB.id)).toBe(true)
		})
	})
})
