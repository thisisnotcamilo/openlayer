import { randomUUID } from 'node:crypto'

import { diffComments } from '@openlayer/db/tables/diff-comments'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { tasks } from '@openlayer/db/tables/tasks'

import { getDiffCommentsProcedure as liveGet } from '../../src/orpc/daemon/diff-comments/get.effect'
import { replyToDiffCommentProcedure as liveReply } from '../../src/orpc/daemon/diff-comments/reply.effect'
import { updateDiffCommentsProcedure as liveUpdate } from '../../src/orpc/daemon/diff-comments/update.effect'
import { createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { createTestDb } from '../utils/test-db'

const daemonTestAnchor = {
	v: 1 as const,
	repoId: 'repo-daemon-test',
	path: 'src/daemon-test.ts',
	patchHash: 'daemon-test-patch',
	start: { side: 'old' as const, line: 4 },
	end: { side: 'new' as const, line: 8 },
}

export async function createDaemonDiffCommentsTestHarness(name: string) {
	const testDb = await createTestDb(name)
	const runtime = createRuntimeWithTestPostgresLayer(testDb.db)
	const taskIds: [string, string, string] = [randomUUID(), randomUUID(), randomUUID()]
	await testDb.db.insert(tasks).values([
		{
			id: taskIds[0],
			name: `${name} primary task`,
			resource_owner_user_id: 'owner-1',
			created_by: 'owner-1',
		},
		{
			id: taskIds[1],
			name: `${name} sibling task`,
			resource_owner_user_id: 'owner-1',
			created_by: 'owner-1',
		},
		{
			id: taskIds[2],
			name: `${name} other owner task`,
			resource_owner_user_id: 'owner-2',
			created_by: 'owner-2',
		},
	])

	// Shared with the team so every test user can comment; test/authz/task-access.test.ts covers members without access.
	await testDb.db.insert(taskOrganizationAcl).values(
		taskIds.map((taskId, index) => ({
			task_id: taskId,
			resource_owner_user_id: index === 2 ? 'owner-2' : 'owner-1',
			permission_level: 'edit' as const,
			granted_by: 'owner',
		})),
	)

	const hostId = randomUUID()
	await testDb.db.insert(sessions).values({
		task_id: taskIds[0],
		resource_owner_user_id: 'owner-1',
		created_by: 'driver-1',
		host_id: hostId,
		working_directory: '/tmp',
		status: 'ready_for_input',
	})

	const context = (userId = 'driver-1') =>
		createMockDaemonContext({
			auth: createMockDaemonAuth({
				userId,
				hostId,
			}),
			services: { db: testDb.db },
		})

	const insertComment = async (input: {
		readonly taskIndex?: 0 | 1 | 2
		readonly id?: string
		readonly replyToCommentId?: string | null
		readonly contentText?: string
		readonly createdByUserId?: string
		readonly createdByAgent?: boolean
		readonly isResolved?: boolean
		readonly isDeleted?: boolean
		readonly order?: number
	}) => {
		const taskIndex = input.taskIndex ?? 0
		const id = input.id ?? randomUUID()
		const timestamp = BigInt(1_800_000_000_000 + (input.order ?? 0))
		await testDb.db.insert(diffComments).values({
			id,
			resource_owner_user_id: taskIndex === 2 ? 'owner-2' : 'owner-1',
			task_id: taskIds[taskIndex],
			created_by_user_id: input.createdByUserId ?? 'author-1',
			reply_to_comment_id: input.replyToCommentId ?? null,
			content_text: input.contentText ?? 'Comment body',
			content_json: null,
			anchor_json: input.replyToCommentId ? null : daemonTestAnchor,
			is_resolved: input.isResolved ?? false,
			resolved_by_user_id: input.isResolved ? 'resolver-1' : null,
			is_deleted: input.isDeleted ?? false,
			created_by_agent: input.createdByAgent ?? false,
			created_at: timestamp,
			updated_at: timestamp,
		})
		return id
	}

	return {
		db: testDb.db,
		taskIds,
		context,
		insertComment,
		procedures: {
			get: bindProcedureToRuntime(liveGet, runtime),
			reply: bindProcedureToRuntime(liveReply, runtime),
			update: bindProcedureToRuntime(liveUpdate, runtime),
		},
		cleanup: async () => {
			await runtime.dispose()
			await testDb.cleanup()
		},
	}
}
