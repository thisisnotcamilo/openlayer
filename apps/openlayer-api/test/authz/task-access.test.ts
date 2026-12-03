import { randomUUID } from 'node:crypto'

import { DurableStreamTestServer } from '@durable-streams/server'
import { anonymousArtifactCommenters, artifactComments } from '@openlayer/db/tables/artifact-comments'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import {
	type AccessPrincipal,
	seedTaskAccessWorld,
	type TaskAccessRows,
	type TaskAccessWorld,
} from '@openlayer/test-fixtures/task-access-world'
import { call } from '@orpc/server'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { publicCommentGuestIdentityProcedure as liveGuestIdentity } from '../../src/orpc/api/comments/public-comment-guest-identity.effect'
import { createDiffCommentProcedure as liveCreateDiffComment } from '../../src/orpc/api/diff-comments/create.effect'
import { getOrHydrateDurableStreamSessionsProcedure as liveGetOrHydrate } from '../../src/orpc/api/durable-streams/sessions'
import { syncV2ApprovalsProcedure } from '../../src/orpc/api/sync/v2/approvals'
import { syncV2ArtifactCommentsProcedure } from '../../src/orpc/api/sync/v2/artifact-comments'
import { syncV2ArtifactsProcedure } from '../../src/orpc/api/sync/v2/artifacts'
import { syncV2ArtifactsMetadataProcedure } from '../../src/orpc/api/sync/v2/artifacts-metadata'
import { syncV2ConversationEventsProcedure } from '../../src/orpc/api/sync/v2/conversation-events'
import { syncV2DiffCommentsProcedure } from '../../src/orpc/api/sync/v2/diff-comments'
import { syncV2OnlineHostsProcedure } from '../../src/orpc/api/sync/v2/online-hosts'
import { syncV2QueuedMessagesProcedure } from '../../src/orpc/api/sync/v2/queued-messages'
import { syncV2SessionHostsProcedure } from '../../src/orpc/api/sync/v2/session-hosts'
import { syncV2SessionsProcedure } from '../../src/orpc/api/sync/v2/sessions'
import { syncV2TaskOrganizationAclsProcedure } from '../../src/orpc/api/sync/v2/task-organization-acls'
import { syncV2TaskUserAclsProcedure } from '../../src/orpc/api/sync/v2/task-user-acls'
import { syncV2TaskUserSettingsProcedure } from '../../src/orpc/api/sync/v2/task-user-settings'
import { syncV2TaskWorkspaceSetupForHostProcedure } from '../../src/orpc/api/sync/v2/task-workspace-setup-for-host'
import { syncV2TasksProcedure } from '../../src/orpc/api/sync/v2/tasks'
import { getDownloadUrlProcedure as liveDownloadUrl } from '../../src/orpc/api/uploads/download-url.effect'
import { getDaemonDownloadUrlProcedure } from '../../src/orpc/daemon/artifacts/download-url'
import { getDiffCommentsProcedure as liveDaemonGetDiffComments } from '../../src/orpc/daemon/diff-comments/get.effect'
import { createMockApiAuth, createMockApiContext, createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

const principals: AccessPrincipal[] = ['owner', 'viewer', 'prompter', 'outsider']

type ApiContext = ReturnType<typeof createMockApiContext>

type Expectation = Record<AccessPrincipal, (world: TaskAccessWorld) => string[]>

/** Task-scoped rows follow the task: everyone but the outsider sees the private task's rows. */
const taskScoped = (pick: (rows: TaskAccessRows) => string): Expectation => ({
	owner: (world) => [pick(world.privateTask), pick(world.teamTask)],
	viewer: (world) => [pick(world.privateTask), pick(world.teamTask)],
	prompter: (world) => [pick(world.privateTask), pick(world.teamTask)],
	outsider: (world) => [pick(world.teamTask)],
})

describe('task access through the API', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let world: TaskAccessWorld
	let streams: DurableStreamTestServer
	let runtime: ReturnType<typeof createRuntimeWithTestPostgresLayer>
	let guestCommentId: string

	const apiContext = (principal: AccessPrincipal) =>
		createMockApiContext({ auth: createMockApiAuth({ userId: world.users[principal] }), services: { db } })
	const daemonContext = (principal: AccessPrincipal, hostId = world.ownerHostId) =>
		createMockDaemonContext({
			auth: createMockDaemonAuth({ userId: world.users[principal], hostId }),
			services: { db },
		})

	beforeAll(async () => {
		const testDb = await createTestDb('task_access')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		world = await seedTaskAccessWorld(db)
		// A second user runs a daemon on the owner's host but no session anyone can see.
		await db
			.insert(onlineHosts)
			.values({ host_id: world.ownerHostId, user_id: `bystander_${randomUUID().slice(0, 8)}` })
		streams = new DurableStreamTestServer({ port: 0, host: '127.0.0.1' })
		await streams.start()
		runtime = createRuntimeWithTestPostgresLayer(db, { durableStreamsOrigin: streams.url })
		const guestId = randomUUID()
		await db.insert(anonymousArtifactCommenters).values({
			id: guestId,
			artifact_id: world.privateTask.artifactId,
			display_name: 'Guest reviewer',
			email: 'guest@example.com',
		})
		const [guestComment] = await db
			.insert(artifactComments)
			.values({
				artifact_id: world.privateTask.artifactId,
				task_id: world.privateTask.taskId,
				resource_owner_user_id: world.users.owner,
				created_by_user_id: null,
				anonymous_author_id: guestId,
				anonymous_guest_name: 'Guest reviewer',
				created_via_public_share: true,
				content_text: 'guest comment',
			})
			.returning({ id: artifactComments.id })
		guestCommentId = guestComment!.id
	}, 60_000)

	afterAll(async () => {
		await runtime?.dispose()
		await streams?.stop()
		await cleanupTestDb?.()
	}, 30_000)

	const tables: {
		name: string
		read: (context: ApiContext) => Promise<{ rows: Record<string, unknown>[] }>
		key: string
		expected: Expectation
	}[] = [
		{
			name: 'tasks',
			read: (context) => call(syncV2TasksProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: taskScoped((rows) => rows.taskId),
		},
		{
			name: 'sessions',
			read: (context) => call(syncV2SessionsProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: taskScoped((rows) => rows.sessionId),
		},
		{
			name: 'approvals',
			read: (context) => call(syncV2ApprovalsProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: taskScoped((rows) => rows.approvalId),
		},
		{
			name: 'artifactComments',
			read: (context) => call(syncV2ArtifactCommentsProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: {
				...taskScoped((rows) => rows.artifactCommentId),
				owner: (world) => [
					world.privateTask.artifactCommentId,
					world.teamTask.artifactCommentId,
					guestCommentId,
				],
				viewer: (world) => [
					world.privateTask.artifactCommentId,
					world.teamTask.artifactCommentId,
					guestCommentId,
				],
				prompter: (world) => [
					world.privateTask.artifactCommentId,
					world.teamTask.artifactCommentId,
					guestCommentId,
				],
			},
		},
		{
			name: 'diffComments',
			read: (context) => call(syncV2DiffCommentsProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: taskScoped((rows) => rows.diffCommentId),
		},
		{
			name: 'queuedMessages',
			read: (context) => call(syncV2QueuedMessagesProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: taskScoped((rows) => rows.queuedMessageId),
		},
		{
			name: 'taskWorkspaceSetupForHost',
			read: (context) => call(syncV2TaskWorkspaceSetupForHostProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: taskScoped((rows) => rows.workspaceSetupId),
		},
		...[
			{
				name: 'artifacts',
				read: (context: ApiContext) => call(syncV2ArtifactsProcedure, { sorts: [] }, { context }),
			},
			{
				name: 'artifactsMetadata',
				read: (context: ApiContext) => call(syncV2ArtifactsMetadataProcedure, { sorts: [] }, { context }),
			},
		].map(({ name, read }) => ({
			name,
			read,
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
			name: 'taskUserAcls',
			read: (context) => call(syncV2TaskUserAclsProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: {
				owner: (world) => world.privateTask.userAclIds,
				viewer: (world) => world.privateTask.userAclIds,
				prompter: (world) => world.privateTask.userAclIds,
				outsider: () => [],
			},
		},
		{
			name: 'taskOrganizationAcls',
			read: (context) => call(syncV2TaskOrganizationAclsProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: {
				owner: (world) => world.teamTask.organizationAclIds,
				viewer: (world) => world.teamTask.organizationAclIds,
				prompter: (world) => world.teamTask.organizationAclIds,
				outsider: (world) => world.teamTask.organizationAclIds,
			},
		},
		{
			name: 'taskUserSettings',
			read: (context) => call(syncV2TaskUserSettingsProcedure, { sorts: [] }, { context }),
			key: 'id',
			expected: {
				owner: (world) => [world.privateTask.ownerSettingsId, world.teamTask.ownerSettingsId],
				viewer: () => [],
				prompter: () => [],
				outsider: () => [],
			},
		},
		{
			name: 'onlineHosts',
			read: (context) => call(syncV2OnlineHostsProcedure, { sorts: [] }, { context }),
			key: 'host_id',
			expected: {
				owner: (world) => [world.ownerHostId],
				viewer: () => [],
				prompter: (world) => [world.prompterHostId],
				outsider: () => [],
			},
		},
		{
			name: 'sessionHosts',
			read: (context) => call(syncV2SessionHostsProcedure, { sorts: [] }, { context }),
			key: 'host_id',
			expected: {
				owner: (world) => [world.ownerHostId],
				viewer: (world) => [world.ownerHostId],
				prompter: (world) => [world.ownerHostId],
				outsider: (world) => [world.ownerHostId],
			},
		},
	]

	describe.each(tables)('sync.v2.$name', ({ read, key, expected }) => {
		test.each(principals)('returns exactly the rows the %s can see', async (principal) => {
			const result = await read(apiContext(principal))
			expect(result.rows.map((row) => String(row[key])).sort()).toEqual(expected[principal](world).sort())
		})
	})

	test("sync.v2.sessionHosts gives a viewer only the display fields of a shared session's host row", async () => {
		const { rows } = await call(syncV2SessionHostsProcedure, { sorts: [] }, { context: apiContext('viewer') })
		const onOwnerHost = rows.filter((row) => row.host_id === world.ownerHostId)
		expect(onOwnerHost.map((row) => row.user_id)).toEqual([world.users.owner])
		expect(Object.keys(onOwnerHost[0]!).sort()).toEqual(
			['host_id', 'user_id', 'host_name', 'status', 'last_seen', 'update_state'].sort(),
		)
	})

	describe('sync.v2.conversationEvents', () => {
		const eventsOf = async (principal: AccessPrincipal, sessionId: string) => {
			const where = { type: 'comparison', field: ['session_id'], operator: 'eq', value: sessionId } as const
			const result = await call(
				syncV2ConversationEventsProcedure,
				{ where, sorts: [] },
				{ context: apiContext(principal) },
			)
			return result.rows
		}

		test.each<[AccessPrincipal, boolean]>([
			['owner', true],
			['viewer', true],
			['prompter', true],
			['outsider', false],
		])('returns the private transcript to the %s: %s', async (principal, visible) => {
			const rows = await eventsOf(principal, world.privateTask.sessionId)
			expect(rows.map((row) => row.content)).toEqual(visible ? ['private transcript'] : [])
		})

		test('returns the team-shared transcript to a member without a personal grant', async () => {
			const rows = await eventsOf('outsider', world.teamTask.sessionId)
			expect(rows.map((row) => row.id)).toEqual([world.teamTask.eventId])
		})
	})

	describe('diff comments', () => {
		const anchor = {
			v: 1 as const,
			repoId: 'repo',
			path: 'src/file.ts',
			patchHash: 'patch',
			start: { side: 'new' as const, line: 1 },
			end: { side: 'new' as const, line: 1 },
		}

		test.each<[AccessPrincipal, 'allowed' | 'FORBIDDEN' | 'NOT_FOUND']>([
			['viewer', 'FORBIDDEN'],
			['prompter', 'allowed'],
			['outsider', 'NOT_FOUND'],
		])('the %s commenting on the private task: %s', async (principal, outcome) => {
			const create = bindProcedureToRuntime(liveCreateDiffComment, runtime)
			const commenting = call(
				create,
				{ taskId: world.privateTask.taskId, contentText: `from ${principal}`, anchor },
				{ context: apiContext(principal) },
			)
			if (outcome === 'allowed') await expect(commenting).resolves.toMatchObject({ success: true })
			else await expect(commenting).rejects.toMatchObject({ code: outcome })
		})

		test("reads a task's comments for a daemon whose user can see it, and hides them otherwise", async () => {
			const get = bindProcedureToRuntime(liveDaemonGetDiffComments, runtime)
			const input = { taskId: world.privateTask.taskId }
			const owned = await call(get, input, { context: daemonContext('owner') })
			expect(owned.comments.map((thread) => thread.root.id)).toContain(world.privateTask.diffCommentId)
			await expect(call(get, input, { context: daemonContext('outsider') })).rejects.toMatchObject({
				code: 'NOT_FOUND',
			})
		})
	})

	test.each<[AccessPrincipal, boolean]>([
		['owner', true],
		['viewer', true],
		['outsider', false],
	])("reveals a guest commenter's name and email to the %s: %s", async (principal, visible) => {
		const identity = call(
			bindProcedureToRuntime(liveGuestIdentity, runtime),
			{ commentId: guestCommentId },
			{ context: apiContext(principal) },
		)
		if (visible)
			await expect(identity).resolves.toMatchObject({ name: 'Guest reviewer', email: 'guest@example.com' })
		else await expect(identity).rejects.toMatchObject({ code: 'NOT_FOUND' })
	})

	describe('download URLs for an artifact without a task', () => {
		// The seeded artifact is stored inline, so a caller past the access check gets BAD_REQUEST.
		test.each<[AccessPrincipal, string]>([
			['owner', 'BAD_REQUEST'],
			['viewer', 'NOT_FOUND'],
			['outsider', 'NOT_FOUND'],
		])('answers the %s with %s through uploads.downloadUrl', async (principal, code) => {
			const downloadUrl = bindProcedureToRuntime(liveDownloadUrl, runtime)
			await expect(
				call(downloadUrl, { artifactId: world.tasklessArtifactId }, { context: apiContext(principal) }),
			).rejects.toMatchObject({ code })
		})

		// A daemon syncs only the artifacts of tasks it works on, so even its own user's task-less file is not found.
		test.each<AccessPrincipal>(['owner', 'outsider'])(
			'answers the %s daemon with NOT_FOUND through artifacts.downloadUrl',
			async (principal) => {
				await expect(
					call(
						getDaemonDownloadUrlProcedure,
						{ artifactId: world.tasklessArtifactId },
						{ context: daemonContext(principal) },
					),
				).rejects.toMatchObject({ code: 'NOT_FOUND' })
			},
		)
	})

	describe('durableStreams.sessions.getOrHydrate', () => {
		test('hydrates a private session for a member it is shared with', async () => {
			const getOrHydrate = bindProcedureToRuntime(liveGetOrHydrate, runtime)
			const result = await call(
				getOrHydrate,
				{ sessionIds: [world.privateTask.sessionId] },
				{ context: apiContext('viewer') },
			)
			expect(result.streams.map((stream) => stream.sessionId)).toEqual([world.privateTask.sessionId])
		})

		test('refuses a private session to a member without access, revealing nothing about it', async () => {
			const getOrHydrate = bindProcedureToRuntime(liveGetOrHydrate, runtime)
			await expect(
				call(getOrHydrate, { sessionIds: [world.privateTask.sessionId] }, { context: apiContext('outsider') }),
			).rejects.toMatchObject({ code: 'NOT_FOUND' })
		})
	})
})
