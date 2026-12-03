import { diffComments } from '@openlayer/db/tables/diff-comments'
import { tasks } from '@openlayer/db/tables/tasks'
import { call } from '@orpc/server'
import { eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { syncV2DiffCommentsProcedure } from '../../src/orpc/api/sync/v2/diff-comments'
import { createMockApiAuth, createMockApiContext } from '../mocks'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('diff comment sync procedures', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let taskId: string
	let taskCommentIds: string[]
	let otherTaskCommentId: string

	beforeAll(async () => {
		const testDb = await createTestDb('diff_comments_sync')
		cleanupTestDb = testDb.cleanup
		db = testDb.db

		const [task, otherTask] = await db
			.insert(tasks)
			.values([
				{
					name: 'Filtered task',
					resource_owner_user_id: 'owner',
					created_by: 'owner',
				},
				{
					name: 'Other task',
					resource_owner_user_id: 'other-owner',
					created_by: 'other-owner',
				},
			])
			.returning()
		if (!task || !otherTask) throw new Error('Failed to seed tasks')
		taskId = task.id

		const [root, reply] = await db
			.insert(diffComments)
			.values([
				{
					resource_owner_user_id: 'owner',
					task_id: task.id,
					created_by_user_id: 'owner',
					content_text: 'Root',
					anchor_json: {
						v: 1,
						repoId: 'repo-1',
						path: 'src/file.ts',
						patchHash: 'patch-1',
						sourceVersionId: 'repo-1:src/file.ts:reviewed',
						selectedDiff: ' keep\n-old\n+new',
						start: { side: 'old', line: 2 },
						end: { side: 'new', line: 5 },
					},
				},
				{
					resource_owner_user_id: 'owner',
					task_id: task.id,
					created_by_user_id: 'member',
					content_text: 'Reply',
				},
			])
			.returning()
		if (!root || !reply) throw new Error('Failed to seed task comments')
		await db.update(diffComments).set({ reply_to_comment_id: root.id }).where(eq(diffComments.id, reply.id))
		taskCommentIds = [root.id, reply.id]

		const [otherTaskComment] = await db
			.insert(diffComments)
			.values({
				resource_owner_user_id: 'other-owner',
				task_id: otherTask.id,
				created_by_user_id: 'other-owner',
				content_text: 'Other task comment',
				anchor_json: {
					v: 1,
					repoId: 'repo-2',
					path: 'src/hidden.ts',
					patchHash: 'patch-2',
					start: { side: 'new', line: 1 },
					end: { side: 'new', line: 1 },
				},
			})
			.returning()
		if (!otherTaskComment) throw new Error('Failed to seed the other task comment')
		otherTaskCommentId = otherTaskComment.id
	}, 60_000)

	afterAll(async () => {
		await cleanupTestDb?.()
	}, 30_000)

	function context() {
		return createMockApiContext({
			auth: createMockApiAuth({ userId: 'owner' }),
			services: { db },
		})
	}

	test("returns the owner's task comments and hides another owner's private task", async () => {
		const result = await call(syncV2DiffCommentsProcedure, { sorts: [] }, { context: context() })
		expect(result.rows.map((row) => row.id).sort()).toEqual([...taskCommentIds].sort())
		expect(result.rows.map((row) => row.id)).not.toContain(otherTaskCommentId)
	})

	test('returns the anchor with its left-side sourceVersionId and selected diff', async () => {
		const result = await call(syncV2DiffCommentsProcedure, { sorts: [] }, { context: context() })
		const root = result.rows.find((row) => row.id === taskCommentIds[0])
		expect(root?.anchor_json?.sourceVersionId).toBe('repo-1:src/file.ts:reviewed')
		expect(root?.anchor_json?.selectedDiff).toBe(' keep\n-old\n+new')
	})

	test('filters by task', async () => {
		const result = await call(
			syncV2DiffCommentsProcedure,
			{
				sorts: [],
				where: { type: 'comparison', field: ['task_id'], operator: 'eq', value: taskId },
			},
			{ context: context() },
		)
		expect(result.rows.map((row) => row.id).sort()).toEqual([...taskCommentIds].sort())
	})
})
