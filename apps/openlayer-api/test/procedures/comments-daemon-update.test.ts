import { randomUUID } from 'node:crypto'

import { artifactComments } from '@openlayer/db/tables/artifact-comments'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { call } from '@orpc/server'
import { eq, inArray } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createCommentProcedure } from '../../src/orpc/api/comments/create'
import { upsertArtifactProcedure } from '../../src/orpc/daemon/artifacts/upsert'
import { updateCommentProcedure } from '../../src/orpc/daemon/comments/update'
import { createMockApiAuth, createMockApiContext, createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('daemon/comments/update', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase

	const userId = 'user_comments_daemon_update'
	const hostId = randomUUID()

	let taskId: string
	let artifactId: string
	const artifactFilename = 'daemon-update-test.md'

	beforeAll(async () => {
		const testDb = await createTestDb('comments_daemon_update')
		cleanupTestDb = testDb.cleanup
		db = testDb.db

		const [task] = await db
			.insert(tasks)
			.values({
				name: 'daemon update test task',
				resource_owner_user_id: userId,
				created_by: userId,
			})
			.returning()

		if (!task) throw new Error('Unable to insert task for setup')
		taskId = task.id
		await db.insert(sessions).values({
			task_id: taskId,
			resource_owner_user_id: userId,
			created_by: userId,
			host_id: hostId,
			working_directory: '/tmp',
			status: 'ready_for_input',
		})

		const daemonAuth = createMockDaemonAuth({ userId, hostId })
		const artifactResult = await call(
			upsertArtifactProcedure,
			{ taskId, fileName: artifactFilename, content: '# Daemon Update Test' },
			{
				context: createMockDaemonContext({ auth: daemonAuth, services: { db } }),
			},
		)
		artifactId = artifactResult.artifactId
	}, 60000)

	afterAll(async () => {
		await cleanupTestDb?.()
	}, 30000)

	function makeApiContext(uid = userId) {
		return createMockApiContext({
			auth: createMockApiAuth({ userId: uid }),
			services: { db },
		})
	}

	function makeDaemonContext(uid = userId) {
		return createMockDaemonContext({
			auth: createMockDaemonAuth({ userId: uid, hostId }),
			services: { db },
		})
	}

	async function createComment(contentText: string, replyToCommentId?: string) {
		const result = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText,
				...(replyToCommentId ? { replyToCommentId } : {}),
			},
			{ context: makeApiContext() },
		)

		return result.commentId
	}

	async function createThreadFixture() {
		const rootId = await createComment('Root comment')
		const childId = await createComment('Child reply', rootId)
		const siblingId = await createComment('Sibling reply', rootId)

		return { rootId, childId, siblingId }
	}

	async function getCommentsByIds(commentIds: string[]) {
		return db
			.select({
				id: artifactComments.id,
				is_resolved: artifactComments.is_resolved,
				resolved_by_user_id: artifactComments.resolved_by_user_id,
				is_deleted: artifactComments.is_deleted,
			})
			.from(artifactComments)
			.where(inArray(artifactComments.id, commentIds))
	}

	test('resolved=true on a reply truncated ID cascades to the full thread', async () => {
		const { rootId, childId, siblingId } = await createThreadFixture()

		const result = await call(
			updateCommentProcedure,
			{
				taskId,
				artifactFilename,
				truncatedCommentIds: [childId.slice(-8)],
				resolved: true,
			},
			{ context: makeDaemonContext() },
		)

		expect(result.success).toBe(true)
		expect(result.updated).toEqual([{ truncatedId: childId.slice(-8), commentId: childId }])
		expect(result.failed).toEqual([])
		expect(result.transactionId).toBeTypeOf('string')

		const rows = await getCommentsByIds([rootId, childId, siblingId])
		expect(rows).toHaveLength(3)
		expect(rows.every((row) => row.is_resolved)).toBe(true)
		expect(rows.every((row) => row.resolved_by_user_id === userId)).toBe(true)
	})

	test('resolved=false on a reply truncated ID clears the full thread', async () => {
		const { rootId, childId, siblingId } = await createThreadFixture()

		await call(
			updateCommentProcedure,
			{
				taskId,
				artifactFilename,
				truncatedCommentIds: [rootId.slice(-8)],
				resolved: true,
			},
			{ context: makeDaemonContext() },
		)

		const result = await call(
			updateCommentProcedure,
			{
				taskId,
				artifactFilename,
				truncatedCommentIds: [childId.slice(-8)],
				resolved: false,
			},
			{ context: makeDaemonContext() },
		)

		expect(result.success).toBe(true)
		expect(result.updated).toEqual([{ truncatedId: childId.slice(-8), commentId: childId }])
		expect(result.failed).toEqual([])

		const rows = await getCommentsByIds([rootId, childId, siblingId])
		expect(rows).toHaveLength(3)
		expect(rows.every((row) => row.is_resolved === false)).toBe(true)
		expect(rows.every((row) => row.resolved_by_user_id === null)).toBe(true)
	})

	test('deleted updates stay row-scoped when combined with resolved cascade', async () => {
		const { rootId, childId, siblingId } = await createThreadFixture()

		const result = await call(
			updateCommentProcedure,
			{
				taskId,
				artifactFilename,
				truncatedCommentIds: [childId.slice(-8)],
				resolved: true,
				deleted: true,
			},
			{ context: makeDaemonContext() },
		)

		expect(result.success).toBe(true)
		expect(result.updated).toEqual([{ truncatedId: childId.slice(-8), commentId: childId }])
		expect(result.failed).toEqual([])

		const rows = await getCommentsByIds([rootId, childId, siblingId])
		expect(rows).toHaveLength(3)
		expect(rows.find((row) => row.id === rootId)?.is_deleted).toBe(false)
		expect(rows.find((row) => row.id === childId)?.is_deleted).toBe(true)
		expect(rows.find((row) => row.id === siblingId)?.is_deleted).toBe(false)
		expect(rows.every((row) => row.is_resolved)).toBe(true)
		expect(rows.every((row) => row.resolved_by_user_id === userId)).toBe(true)
	})

	test('refuses the daemon of a member who can only read the task, so it cannot delete or resolve comments', async () => {
		// Given a read-only member whose daemon runs a session of the task on this host
		const readerId = 'daemon-update-reader'
		await db.insert(taskUserAcl).values({
			task_id: taskId,
			subject_user_id: readerId,
			resource_owner_user_id: userId,
			permission_level: 'read',
			granted_by: userId,
		})
		await db.insert(sessions).values({
			task_id: taskId,
			resource_owner_user_id: userId,
			created_by: readerId,
			host_id: hostId,
			working_directory: '/tmp',
			status: 'ready_for_input',
		})
		const { rootId } = await createThreadFixture()

		// When that daemon deletes and resolves the owner's comment
		const updating = call(
			updateCommentProcedure,
			{ taskId, artifactFilename, truncatedCommentIds: [rootId.slice(-8)], deleted: true, resolved: true },
			{ context: makeDaemonContext(readerId) },
		)

		// Then the task is not found and the comment is untouched
		await expect(updating).rejects.toMatchObject({ code: 'NOT_FOUND' })
		expect(await getCommentsByIds([rootId])).toMatchObject([{ is_deleted: false, is_resolved: false }])
	})

	test("deletes only the daemon user's own comments, and reports another author's as forbidden", async () => {
		// Given a prompting member's daemon that runs a session, and a comment the task owner wrote
		const prompterId = 'daemon-update-prompter'
		await db.insert(taskUserAcl).values({
			task_id: taskId,
			subject_user_id: prompterId,
			resource_owner_user_id: userId,
			permission_level: 'edit',
			granted_by: userId,
		})
		await db.insert(sessions).values({
			task_id: taskId,
			resource_owner_user_id: userId,
			created_by: prompterId,
			host_id: hostId,
			working_directory: '/tmp',
			status: 'ready_for_input',
		})
		const ownersComment = await createComment('Owner comment')

		// When that daemon deletes the owner's comment
		const result = await call(
			updateCommentProcedure,
			{ taskId, artifactFilename, truncatedCommentIds: [ownersComment.slice(-8)], deleted: true },
			{ context: makeDaemonContext(prompterId) },
		)

		// Then the comment stays, and the failure names it forbidden
		expect(result.failed).toEqual([{ truncatedId: ownersComment.slice(-8), reason: 'forbidden' }])
		expect(await getCommentsByIds([ownersComment])).toMatchObject([{ is_deleted: false }])
	})

	test('ambiguous truncated IDs are reported without applying updates', async () => {
		const suffix = randomUUID().slice(-12)
		const firstCommentId = `${randomUUID().slice(0, 24)}${suffix}`
		const secondCommentId = `${randomUUID().slice(0, 24)}${suffix}`

		await db.insert(artifactComments).values([
			{
				id: firstCommentId,
				resource_owner_user_id: userId,
				task_id: taskId,
				created_by_user_id: userId,
				artifact_id: artifactId,
				content_text: 'First ambiguous root',
			},
			{
				id: secondCommentId,
				resource_owner_user_id: userId,
				task_id: taskId,
				created_by_user_id: userId,
				artifact_id: artifactId,
				content_text: 'Second ambiguous root',
			},
		])

		const result = await call(
			updateCommentProcedure,
			{
				taskId,
				artifactFilename,
				truncatedCommentIds: [suffix],
				resolved: true,
			},
			{ context: makeDaemonContext() },
		)

		expect(result.success).toBe(false)
		expect(result.updated).toEqual([])
		expect(result.failed).toEqual([{ truncatedId: suffix, reason: 'ambiguous' }])

		const matchingRows = await db
			.select({ id: artifactComments.id, is_resolved: artifactComments.is_resolved })
			.from(artifactComments)
			.where(inArray(artifactComments.id, [firstCommentId, secondCommentId]))

		expect(matchingRows).toHaveLength(2)
		expect(matchingRows.every((row) => row.is_resolved === false)).toBe(true)
	})

	test('missing truncated IDs are reported without applying updates', async () => {
		const result = await call(
			updateCommentProcedure,
			{
				taskId,
				artifactFilename,
				truncatedCommentIds: ['deadbeef'],
				resolved: true,
			},
			{ context: makeDaemonContext() },
		)

		expect(result.success).toBe(false)
		expect(result.updated).toEqual([])
		expect(result.failed).toEqual([{ truncatedId: 'deadbeef', reason: 'not_found' }])

		const [missingComment] = await db
			.select()
			.from(artifactComments)
			.where(eq(artifactComments.content_text, 'deadbeef'))

		expect(missingComment).toBeUndefined()
	})
})
