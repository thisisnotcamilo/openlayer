import { randomUUID } from 'node:crypto'

import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import {
	type AccessPrincipal,
	seedTaskAccessWorld,
	type TaskAccessRows,
	type TaskAccessWorld,
} from '@openlayer/test-fixtures/task-access-world'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import {
	createElectricTestContext,
	type ElectricTestContext,
	type ProxyServer,
	readShape,
	waitForItem,
	waitForItemRemoved,
} from './fixtures'

const both = (pick: (rows: TaskAccessRows) => string) => (world: TaskAccessWorld) => [
	pick(world.privateTask),
	pick(world.teamTask),
]
const teamOnly = (pick: (rows: TaskAccessRows) => string) => (world: TaskAccessWorld) => [pick(world.teamTask)]

/**
 * Task-scoped rows follow the task: the owner, the viewer, and the prompter see the private task's rows
 * and the team task's rows; the outsider sees only the team task's rows.
 */
const taskScoped = (pick: (rows: TaskAccessRows) => string) => ({
	owner: both(pick),
	viewer: both(pick),
	prompter: both(pick),
	outsider: teamOnly(pick),
})

type Expectation = Record<AccessPrincipal, (world: TaskAccessWorld) => string[]>

const shapes: { path: string; key: string; expected: Expectation }[] = [
	{ path: '/v2/tasks', key: 'id', expected: taskScoped((rows) => rows.taskId) },
	{ path: '/v2/sessions', key: 'id', expected: taskScoped((rows) => rows.sessionId) },
	{ path: '/v2/events', key: 'id', expected: taskScoped((rows) => rows.eventId) },
	{ path: '/v2/approvals', key: 'id', expected: taskScoped((rows) => rows.approvalId) },
	{ path: '/v2/artifact-comments', key: 'id', expected: taskScoped((rows) => rows.artifactCommentId) },
	{ path: '/v2/diff-comments', key: 'id', expected: taskScoped((rows) => rows.diffCommentId) },
	{ path: '/v2/queued-messages', key: 'id', expected: taskScoped((rows) => rows.queuedMessageId) },
	{
		path: '/v2/task-workspace-setup-for-host',
		key: 'id',
		expected: taskScoped((rows) => rows.workspaceSetupId),
	},
	...['/v2/artifacts', '/v2/artifacts/metadata'].map((path) => ({
		path,
		key: 'id',
		expected: {
			...taskScoped((rows) => rows.artifactId),
			owner: (world: TaskAccessWorld) => [
				world.privateTask.artifactId,
				world.teamTask.artifactId,
				world.tasklessArtifactId,
			],
		},
	})),
	{
		path: '/v2/task-user-acls',
		key: 'id',
		expected: {
			owner: (world) => world.privateTask.userAclIds,
			viewer: (world) => world.privateTask.userAclIds,
			prompter: (world) => world.privateTask.userAclIds,
			outsider: () => [],
		},
	},
	{
		path: '/v2/task-organization-acls',
		key: 'id',
		expected: {
			owner: (world) => world.teamTask.organizationAclIds,
			viewer: (world) => world.teamTask.organizationAclIds,
			prompter: (world) => world.teamTask.organizationAclIds,
			outsider: (world) => world.teamTask.organizationAclIds,
		},
	},
	{
		path: '/v2/task-user-settings',
		key: 'id',
		expected: {
			owner: both((rows) => rows.ownerSettingsId),
			viewer: () => [],
			prompter: () => [],
			outsider: () => [],
		},
	},
	...['/v2/hosts', '/v3/hosts'].map((path) => ({
		path,
		key: 'host_id',
		expected: {
			owner: (world: TaskAccessWorld) => [world.ownerHostId],
			viewer: () => [],
			prompter: (world: TaskAccessWorld) => [world.prompterHostId],
			outsider: () => [],
		},
	})),
	{
		path: '/v3/session-hosts',
		key: 'host_id',
		expected: {
			owner: (world) => [world.ownerHostId],
			viewer: (world) => [world.ownerHostId],
			prompter: (world) => [world.ownerHostId],
			outsider: (world) => [world.ownerHostId],
		},
	},
]

const principals: AccessPrincipal[] = ['owner', 'viewer', 'prompter', 'outsider']

/** Each owner's world holds one session per task and one row of each kind per session. */
const scopedShapes = [
	{
		scoped: (rows: TaskAccessRows) => `/v2/tasks/${rows.taskId}/sessions`,
		unscoped: '/v2/sessions',
		scopeColumn: 'task_id',
		scopeId: (rows: TaskAccessRows) => rows.taskId,
		pick: (rows: TaskAccessRows) => rows.sessionId,
	},
	{
		scoped: (rows: TaskAccessRows) => `/v2/tasks/${rows.taskId}/artifact-comments`,
		unscoped: '/v2/artifact-comments',
		scopeColumn: 'task_id',
		scopeId: (rows: TaskAccessRows) => rows.taskId,
		pick: (rows: TaskAccessRows) => rows.artifactCommentId,
	},
	...(
		[
			['events', '/v2/events', (rows: TaskAccessRows) => rows.eventId],
			['queued-messages', '/v2/queued-messages', (rows: TaskAccessRows) => rows.queuedMessageId],
			['approvals', '/v2/approvals', (rows: TaskAccessRows) => rows.approvalId],
		] as const
	).map(([shape, unscoped, pick]) => ({
		scoped: (rows: TaskAccessRows) => `/v2/sessions/${rows.sessionId}/${shape}`,
		unscoped,
		scopeColumn: 'session_id',
		scopeId: (rows: TaskAccessRows) => rows.sessionId,
		pick,
	})),
]

const privateHostDetails = {
	machine: { os: 'darwin', arch: 'arm64', cpuModel: 'M3', cpuCores: 8, memTotalBytes: 1, uptimeSec: 1 },
	stats: { capturedAt: 1, cpuPct: 50, memUsedBytes: 1, memTotalBytes: 1, sessionCount: 1 },
	coding_agent_usage_limits: {},
	capabilities: ['repositories'],
}

describe('task access through the proxy shapes', () => {
	let ctx: ElectricTestContext
	let world: TaskAccessWorld
	const servers = {} as Record<AccessPrincipal, ProxyServer>

	const bystander = `bystander_${randomUUID().slice(0, 8)}`

	beforeAll(async () => {
		ctx = await createElectricTestContext()
		world = await seedTaskAccessWorld(ctx.db)
		await ctx.db
			.update(onlineHosts)
			.set(privateHostDetails)
			.where(and(eq(onlineHosts.host_id, world.ownerHostId), eq(onlineHosts.user_id, world.users.owner)))
		// A second user runs a daemon on the owner's host but no session anyone can see.
		await ctx.db.insert(onlineHosts).values({
			host_id: world.ownerHostId,
			user_id: bystander,
			host_name: 'bystander-host',
			...privateHostDetails,
		})
		for (const principal of principals) {
			servers[principal] = ctx.createProxyServer({
				user: { userId: world.users[principal], displayName: principal },
				key: `task-access-${principal}-${world.users[principal]}`,
			})
		}
	}, 60_000)

	afterAll(async () => {
		await ctx?.shutdown()
	})

	describe.each(shapes)('$path', ({ path, key, expected }) => {
		test.each(principals)('returns exactly the rows the %s can see', async (principal) => {
			const rows = await readShape(servers[principal], path)
			// The shapes are server-wide, so ignore rows other test files seeded.
			const worldIds = new Set(Object.values(expected).flatMap((select) => select(world)))
			const ids = rows.map((row) => String(row[key])).filter((id) => worldIds.has(id))
			expect(ids.sort()).toEqual(expected[principal](world).sort())
		})
	})

	test("a viewer of a shared session reads only the display fields of its creator's host, and no other user's row on it", async () => {
		const rows = await readShape(servers.viewer, '/v3/session-hosts')
		const onOwnerHost = rows.filter((row) => row.host_id === world.ownerHostId)
		expect(onOwnerHost.map((row) => row.user_id)).toEqual([world.users.owner])
		expect(Object.keys(onOwnerHost[0]!).sort()).toEqual(
			['host_id', 'user_id', 'host_name', 'status', 'last_seen', 'update_state'].sort(),
		)
	})

	test('the owner still reads the machine details of their own host row', async () => {
		const rows = await readShape(servers.owner, '/v3/hosts')
		const ownRow = rows.find((row) => row.host_id === world.ownerHostId)
		expect(JSON.parse(String(ownRow?.machine))).toEqual(privateHostDetails.machine)
	})

	test('a member without access cannot read a private transcript through /v2/events', async () => {
		const outsiderRows = await readShape(servers.outsider, '/v2/events')
		expect(outsiderRows.map((row) => row.id)).not.toContain(world.privateTask.eventId)
		expect(outsiderRows.map((row) => row.content)).not.toContain('private transcript')
		const viewerRows = await readShape(servers.viewer, '/v2/events')
		expect(viewerRows.map((row) => row.content)).toContain('private transcript')
	})

	test('/v2/tasks/:taskId/artifacts returns a private task artifact only to members who can see the task', async () => {
		const path = `/v2/tasks/${world.privateTask.taskId}/artifacts`
		expect((await readShape(servers.viewer, path)).map((row) => row.id)).toEqual([world.privateTask.artifactId])
		expect(await readShape(servers.outsider, path)).toEqual([])
	})

	describe.each(scopedShapes)('$scoped', ({ scoped, unscoped, scopeColumn, scopeId, pick }) => {
		test.each(principals)(
			"returns the %s the unscoped shape's rows for that id, and nothing for a task they cannot see",
			async (principal) => {
				const unscopedRows = await readShape(servers[principal], unscoped)
				for (const rows of [world.privateTask, world.teamTask]) {
					const scopedIds = (await readShape(servers[principal], scoped(rows))).map((row) => row.id)
					const canSee = principal !== 'outsider' || rows === world.teamTask
					expect(scopedIds).toEqual(canSee ? [pick(rows)] : [])
					expect(scopedIds).toEqual(
						unscopedRows.filter((row) => row[scopeColumn] === scopeId(rows)).map((row) => row.id),
					)
				}
			},
		)
	})

	test('a grant shows a private transcript live and its revocation hides it again', async () => {
		const eventId = world.privateTask.eventId
		const events = await ctx.createEventsV2Collection({ server: servers.outsider })
		await waitForItem(events, world.teamTask.eventId, { timeout: 10_000 })
		expect(events.has(eventId)).toBe(false)
		const [grant] = await ctx.db
			.insert(taskUserAcl)
			.values({
				task_id: world.privateTask.taskId,
				subject_user_id: world.users.outsider,
				resource_owner_user_id: world.users.owner,
				permission_level: 'read',
				granted_by: world.users.owner,
			})
			.returning({ id: taskUserAcl.id })
		await waitForItem(events, eventId, { timeout: 10_000 })
		await ctx.db.delete(taskUserAcl).where(eq(taskUserAcl.id, grant!.id))
		await waitForItemRemoved(events, eventId, { timeout: 10_000 })
	}, 60_000)
})
