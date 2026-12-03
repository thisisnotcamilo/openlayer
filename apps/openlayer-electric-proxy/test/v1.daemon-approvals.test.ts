import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createElectricTestContext, createTestUser, type ElectricTestContext, waitForItem } from './fixtures'
import { createDaemonApprovalsCollection } from './fixtures/collection-factories'

const CI = !!process.env.CI

/**
 * Daemon Approvals Sync Tests
 *
 * Tests for the /v1/daemon/approvals endpoint which filters approvals by:
 * 1. host_id (from daemon auth token) - CRITICAL for daemon isolation
 * 2. ACL (via task_id if set, or resource_owner_user_id if task_id is NULL)
 */
describe.skipIf(CI)('/v1/daemon/approvals sync tests', () => {
	let ctx: ElectricTestContext

	beforeAll(async () => {
		ctx = await createElectricTestContext()
	})

	afterAll(async () => {
		await ctx.shutdown()
	})

	// =========================================================================
	// Section A: Golden Path
	// =========================================================================
	describe('Section A: Golden Path', () => {
		test('DA1: Approval syncs to daemon when host_id matches daemon token hostId', async () => {
			const testId = randomUUID().slice(0, 8)
			const owner = createTestUser(`da1_owner_${testId}`)
			const hostId = randomUUID()

			const server = ctx.createProxyServer({
				user: owner,
				hostId,
				key: `da1_${testId}`,
			})

			const approvalsCollection = await ctx.createDaemonApprovalsCollection({ server })

			// Create task + session for approval
			const task = await ctx.seedTask({
				name: `DA1 Task ${testId}`,
				resource_owner_user_id: owner.userId,
				created_by: owner.userId,
			})

			const session = await ctx.seedSession({
				resource_owner_user_id: owner.userId,
				task_id: task.id,
				working_directory: tmpdir(),
				status: 'draft',
				host_id: hostId,
				created_by: owner.userId,
			})

			// Create approval with matching host_id
			const approval = await ctx.seedApproval({
				session_id: session.id,
				user_id: owner.userId,
				host_id: hostId, // Matches daemon's hostId
				resource_owner_user_id: owner.userId,
				task_id: task.id,
				tool_use_id: 'test_tool_use',
				tool_name: 'test_tool',
			})

			await waitForItem(approvalsCollection, approval.id, { timeout: 10_000 })
			expect(approvalsCollection.has(approval.id)).toBe(true)
		})
	})

	// =========================================================================
	// Section B: Adversarial/Isolation (CRITICAL)
	// =========================================================================
	describe('Section B: Adversarial/Isolation', () => {
		test('DA2: Approval does NOT sync to daemon with different hostId', async () => {
			const testId = randomUUID().slice(0, 8)
			const owner = createTestUser(`da2_owner_${testId}`)
			const hostIdA = randomUUID()
			const hostIdB = randomUUID()

			// Create daemon proxy with hostIdB
			const daemonServerB = ctx.createProxyServer({
				user: owner,
				hostId: hostIdB,
				key: `da2_daemonB_${testId}`,
			})

			const daemonApprovalsCollection = await ctx.createDaemonApprovalsCollection({ server: daemonServerB })

			// Create task + session
			const task = await ctx.seedTask({
				name: `DA2 Task ${testId}`,
				resource_owner_user_id: owner.userId,
				created_by: owner.userId,
			})

			const session = await ctx.seedSession({
				resource_owner_user_id: owner.userId,
				task_id: task.id,
				working_directory: tmpdir(),
				status: 'draft',
				host_id: hostIdA,
				created_by: owner.userId,
			})

			// Create approval with hostIdA (different from daemon's hostIdB)
			const approval = await ctx.seedApproval({
				session_id: session.id,
				user_id: owner.userId,
				host_id: hostIdA, // Does NOT match daemon's hostIdB
				resource_owner_user_id: owner.userId,
				task_id: task.id,
				tool_use_id: 'test_tool_use',
				tool_name: 'test_tool',
			})

			await ctx.withElectricSentinel(daemonApprovalsCollection, async (tx) => {
				await tx
					.update(ctx.tables.approvals)
					.set({ status: 'pending' })
					.where(eq(ctx.tables.approvals.id, approval.id))
				const [sentinel] = await tx
					.insert(ctx.tables.approvals)
					.values({
						session_id: session.id,
						user_id: owner.userId,
						host_id: hostIdB,
						resource_owner_user_id: owner.userId,
						task_id: null,
						tool_use_id: `da2_sentinel_${testId}`,
						tool_name: 'test_tool',
					})
					.returning()
				if (!sentinel) throw new Error('Failed to seed approval barrier')
				return { result: undefined, sentinelId: sentinel.id }
			})

			// Daemon B should NOT see the approval (different host_id)
			expect(daemonApprovalsCollection.has(approval.id)).toBe(false)
		})

		test('DA4: Daemon on hostA does NOT see approvals on hostB (same user)', async () => {
			const testId = randomUUID().slice(0, 8)
			const owner = createTestUser(`da4_owner_${testId}`)
			const hostIdA = randomUUID()
			const hostIdB = randomUUID()

			// Create two daemon proxies with different hostIds
			const daemonServerA = ctx.createProxyServer({
				user: owner,
				hostId: hostIdA,
				key: `da4_daemonA_${testId}`,
			})

			const daemonServerB = ctx.createProxyServer({
				user: owner,
				hostId: hostIdB,
				key: `da4_daemonB_${testId}`,
			})

			const daemonApprovalsCollectionA = await ctx.createDaemonApprovalsCollection({ server: daemonServerA })
			const daemonApprovalsCollectionB = await ctx.createDaemonApprovalsCollection({ server: daemonServerB })

			// Create task + session on hostA
			const task = await ctx.seedTask({
				name: `DA4 Task ${testId}`,
				resource_owner_user_id: owner.userId,
				created_by: owner.userId,
			})

			const session = await ctx.seedSession({
				resource_owner_user_id: owner.userId,
				task_id: task.id,
				working_directory: tmpdir(),
				status: 'draft',
				host_id: hostIdA,
				created_by: owner.userId,
			})

			// Create approval on hostA
			const approval = await ctx.seedApproval({
				session_id: session.id,
				user_id: owner.userId,
				host_id: hostIdA,
				resource_owner_user_id: owner.userId,
				task_id: task.id,
				tool_use_id: 'test_tool_use',
				tool_name: 'test_tool',
			})

			// Wait for daemon A to see it
			await waitForItem(daemonApprovalsCollectionA, approval.id, { timeout: 10_000 })

			await ctx.withElectricSentinel(daemonApprovalsCollectionB, async (tx) => {
				await tx
					.update(ctx.tables.approvals)
					.set({ status: 'pending' })
					.where(eq(ctx.tables.approvals.id, approval.id))
				const [sentinel] = await tx
					.insert(ctx.tables.approvals)
					.values({
						session_id: session.id,
						user_id: owner.userId,
						host_id: hostIdB,
						resource_owner_user_id: owner.userId,
						task_id: null,
						tool_use_id: `da4_sentinel_${testId}`,
						tool_name: 'test_tool',
					})
					.returning()
				if (!sentinel) throw new Error('Failed to seed approval barrier')
				return { result: undefined, sentinelId: sentinel.id }
			})

			// Daemon A sees it
			expect(daemonApprovalsCollectionA.has(approval.id)).toBe(true)

			// Daemon B does NOT see it (different host_id)
			expect(daemonApprovalsCollectionB.has(approval.id)).toBe(false)
		})
	})

	// =========================================================================
	// Section C: ACL Edge Cases
	// =========================================================================
	describe('Section C: ACL Edge Cases', () => {
		test('DA5: Approval with task_id = NULL syncs via resource_owner_user_id match only', async () => {
			const testId = randomUUID().slice(0, 8)
			const userA = createTestUser(`da5_userA_${testId}`)
			const userB = createTestUser(`da5_userB_${testId}`)
			const hostId = randomUUID()

			// Create daemon proxies for both users (same host)
			const daemonServerA = ctx.createProxyServer({
				user: userA,
				hostId,
				key: `da5_daemonA_${testId}`,
			})

			const daemonServerB = ctx.createProxyServer({
				user: userB,
				hostId,
				key: `da5_daemonB_${testId}`,
			})

			const daemonApprovalsCollectionA = await ctx.createDaemonApprovalsCollection({ server: daemonServerA })
			const daemonApprovalsCollectionB = await ctx.createDaemonApprovalsCollection({ server: daemonServerB })

			// Create session for userA (without task_id linkage)
			const session = await ctx.seedSession({
				resource_owner_user_id: userA.userId,
				task_id: null,
				working_directory: tmpdir(),
				status: 'draft',
				host_id: hostId,
				created_by: userA.userId,
			})

			// Create approval with task_id = NULL owned by userA
			const approval = await ctx.seedApproval({
				session_id: session.id,
				user_id: userA.userId,
				host_id: hostId,
				resource_owner_user_id: userA.userId,
				task_id: null, // No task linkage
				tool_use_id: 'test_tool_use',
				tool_name: 'test_tool',
			})

			// Wait for userA's daemon to see it
			await waitForItem(daemonApprovalsCollectionA, approval.id, { timeout: 10_000 })

			await ctx.withElectricSentinel(daemonApprovalsCollectionB, async (tx) => {
				await tx
					.update(ctx.tables.approvals)
					.set({ status: 'pending' })
					.where(eq(ctx.tables.approvals.id, approval.id))
				const [sentinel] = await tx
					.insert(ctx.tables.approvals)
					.values({
						session_id: session.id,
						user_id: userB.userId,
						host_id: hostId,
						resource_owner_user_id: userB.userId,
						task_id: null,
						tool_use_id: `da5_sentinel_${testId}`,
						tool_name: 'test_tool',
					})
					.returning()
				if (!sentinel) throw new Error('Failed to seed approval barrier')
				return { result: undefined, sentinelId: sentinel.id }
			})

			// UserA's daemon sees it (owner)
			expect(daemonApprovalsCollectionA.has(approval.id)).toBe(true)

			// UserB's daemon does NOT see it (no ACL path when task_id is NULL)
			expect(daemonApprovalsCollectionB.has(approval.id)).toBe(false)
		})

		test("DA6: Another user's approval on the same host stays hidden from a grantee's daemon", async () => {
			const testId = randomUUID().slice(0, 8)
			const owner = createTestUser(`da6_owner_${testId}`)
			const grantee = createTestUser(`da6_grantee_${testId}`)
			const hostId = randomUUID()

			// Create daemon proxy for grantee
			const granteeServer = ctx.createProxyServer({
				user: grantee,
				hostId,
				key: `da6_grantee_${testId}`,
			})

			const granteeApprovalsCollection = await ctx.createDaemonApprovalsCollection({ server: granteeServer })

			// Create task owned by owner
			const task = await ctx.seedTask({
				name: `DA6 Task ${testId}`,
				resource_owner_user_id: owner.userId,
				created_by: owner.userId,
			})

			// Create session + approval
			const session = await ctx.seedSession({
				resource_owner_user_id: owner.userId,
				task_id: task.id,
				working_directory: tmpdir(),
				status: 'draft',
				host_id: hostId,
				created_by: owner.userId,
			})

			const approval = await ctx.seedApproval({
				session_id: session.id,
				user_id: owner.userId,
				host_id: hostId,
				resource_owner_user_id: owner.userId,
				task_id: task.id,
				tool_use_id: 'test_tool_use',
				tool_name: 'test_tool',
			})

			await ctx.withElectricSentinel(granteeApprovalsCollection, async (tx) => {
				await tx
					.update(ctx.tables.approvals)
					.set({ status: 'pending' })
					.where(eq(ctx.tables.approvals.id, approval.id))
				const [sentinel] = await tx
					.insert(ctx.tables.approvals)
					.values({
						session_id: session.id,
						user_id: grantee.userId,
						host_id: hostId,
						resource_owner_user_id: grantee.userId,
						task_id: null,
						tool_use_id: `da6_sentinel_${testId}`,
						tool_name: 'test_tool',
					})
					.returning()
				if (!sentinel) throw new Error('Failed to seed approval barrier')
				return { result: undefined, sentinelId: sentinel.id }
			})
			expect(granteeApprovalsCollection.has(approval.id)).toBe(false)

			// A grant lets the grantee read the task, never answer the owner's approvals from the grantee's daemon
			await ctx.withElectricSentinel(granteeApprovalsCollection, async (tx) => {
				await tx.insert(ctx.tables.taskUserAcl).values({
					granted_by: owner.userId,
					task_id: task.id,
					subject_user_id: grantee.userId,
					resource_owner_user_id: owner.userId,
					permission_level: 'edit',
				})
				const [sentinel] = await tx
					.insert(ctx.tables.approvals)
					.values({
						session_id: session.id,
						user_id: grantee.userId,
						host_id: hostId,
						resource_owner_user_id: grantee.userId,
						task_id: null,
						tool_use_id: `da6_after_grant_${testId}`,
						tool_name: 'test_tool',
					})
					.returning()
				if (!sentinel) throw new Error('Failed to seed approval barrier')
				return { result: undefined, sentinelId: sentinel.id }
			})
			expect(granteeApprovalsCollection.has(approval.id)).toBe(false)
		})
	})

	// =========================================================================
	// Section D: Error Handling
	// =========================================================================
	describe('Section D: Error Handling', () => {
		test('DA8: Request returns 400 when daemon token missing hostId', async () => {
			const testId = randomUUID().slice(0, 8)
			const owner = createTestUser(`da8_owner_${testId}`)

			// Track errors
			const errors: unknown[] = []

			// Create daemon proxy WITHOUT hostId
			const daemonServer = ctx.createProxyServer({
				user: owner,
				// hostId: undefined, // Missing hostId
				key: `da8_daemon_${testId}`,
			})

			// Create collection directly (skip setupLiveQuery/waitForReady since this
			// collection is intentionally misconfigured and will never reach 'ready')
			const _daemonApprovalsCollection = createDaemonApprovalsCollection({
				server: daemonServer,
				onError: (err) => {
					errors.push(err)
				},
			})

			// Wait for error to be caught
			await sleep(2000)

			// Should have received an error
			expect(errors.length).toBeGreaterThan(0)

			// The error should be about missing hostId (400 Bad Request)
			const error = errors[0] as any
			expect(error?.message).toContain('400')
		})
	})
})
