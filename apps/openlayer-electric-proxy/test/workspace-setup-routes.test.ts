import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createElectricTestContext, createTestUser, type ElectricTestContext, waitForItem } from './fixtures'

const CI = Boolean(process.env.CI)

describe.skipIf(CI)('workspace setup Electric routes', () => {
	let ctx: ElectricTestContext

	beforeAll(async () => {
		ctx = await createElectricTestContext()
	})

	afterAll(async () => {
		await ctx.shutdown()
	})

	test('v2 user route exposes setup rows to a member the task is shared with', async () => {
		const owner = createTestUser(`workspace-owner-${randomUUID()}`)
		const viewer = createTestUser(`workspace-viewer-${randomUUID()}`)
		const server = ctx.createProxyServer({
			user: viewer,
			key: `workspace-v2-${randomUUID()}`,
		})
		const collection = await ctx.createTaskWorkspaceSetupForHostV2Collection({ server })
		const task = await ctx.seedTask({
			name: 'Workspace setup v2 visibility',
			created_by: owner.userId,
			resource_owner_user_id: owner.userId,
		})
		await ctx.seedTaskUserAcl({
			task_id: task.id,
			subject_user_id: viewer.userId,
			resource_owner_user_id: owner.userId,
			permission_level: 'read',
			granted_by: owner.userId,
		})
		const row = await ctx.seedTaskWorkspaceSetupForHost({
			task_id: task.id,
			host_id: randomUUID(),
			status: 'preflight',
			workspace_setup_state: { specVersion: 1, repos: [{ localPath: '.', status: 'preflight' }] },
		})

		await waitForItem(collection, row.id, { timeout: 10_000 })
		expect(collection.has(row.id)).toBe(true)
	})

	test('daemon route exposes only rows for the host in the daemon token', async () => {
		const owner = createTestUser(`workspace-daemon-${randomUUID()}`)
		const hostId = randomUUID()
		const otherHostId = randomUUID()
		const server = ctx.createProxyServer({
			user: owner,
			hostId,
			key: `workspace-daemon-${randomUUID()}`,
		})
		const collection = await ctx.createDaemonWorkspaceSetupCollection({ server })
		const task = await ctx.seedTask({
			name: 'Workspace setup daemon host scope',
			created_by: owner.userId,
			resource_owner_user_id: owner.userId,
		})
		const matching = await ctx.seedTaskWorkspaceSetupForHost({
			task_id: task.id,
			host_id: hostId,
			status: 'worktree',
			workspace_setup_state: { specVersion: 1, repos: [{ localPath: '.', status: 'worktree' }] },
		})
		const other = await ctx.seedTaskWorkspaceSetupForHost({
			task_id: task.id,
			host_id: otherHostId,
			status: 'done',
			workspace_setup_state: { specVersion: 1, repos: [{ localPath: '.', status: 'done' }] },
		})

		await waitForItem(collection, matching.id, { timeout: 10_000 })
		await sleep(1_000)
		expect(collection.has(matching.id)).toBe(true)
		expect(collection.has(other.id)).toBe(false)
	})

	test("daemon route hides another user's private task setup on the same host", async () => {
		const owner = createTestUser(`workspace-private-owner-${randomUUID()}`)
		const neighbour = createTestUser(`workspace-neighbour-${randomUUID()}`)
		const hostId = randomUUID()
		const server = ctx.createProxyServer({ user: neighbour, hostId, key: `workspace-neighbour-${randomUUID()}` })
		const collection = await ctx.createDaemonWorkspaceSetupCollection({ server })
		const privateTask = await ctx.seedTask({
			name: 'Private',
			created_by: owner.userId,
			resource_owner_user_id: owner.userId,
		})
		const ownTask = await ctx.seedTask({
			name: 'Own',
			created_by: neighbour.userId,
			resource_owner_user_id: neighbour.userId,
		})
		const hidden = await ctx.seedTaskWorkspaceSetupForHost({
			task_id: privateTask.id,
			host_id: hostId,
			workspace_setup_state: { specVersion: 1, repos: [] },
		})
		const own = await ctx.seedTaskWorkspaceSetupForHost({
			task_id: ownTask.id,
			host_id: hostId,
			workspace_setup_state: { specVersion: 1, repos: [] },
		})

		await waitForItem(collection, own.id, { timeout: 10_000 })
		expect(collection.has(hidden.id)).toBe(false)
	})
})
