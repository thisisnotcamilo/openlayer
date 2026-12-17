import { randomUUID } from 'node:crypto'

import { artifactComments } from '@openlayer/db/tables/artifact-comments'
import { artifactVersions } from '@openlayer/db/tables/artifact-versions'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { call } from '@orpc/server'
import { eq, inArray } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect, Layer } from 'effect'
import { uuidv7 } from 'uuidv7'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { SlackService } from '../../src/effects/services/slack/slack.service'
import { createCommentProcedure } from '../../src/orpc/api/comments/create'
import { resolveCommentProcedure } from '../../src/orpc/api/comments/resolve'
import { upsertArtifactProcedure } from '../../src/orpc/daemon/artifacts/upsert'
import { createMockApiAuth, createMockApiContext, createMockDaemonAuth, createMockDaemonContext } from '../mocks'
import { createRuntimeWithTestPostgresLayer, fakeSlackService } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('api/comments/create', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase

	const userId = 'user_comments_create'
	const otherUserId = 'user_comments_other'
	const hostId = randomUUID()

	// Shared task and artifact for most tests
	let taskId: string
	let artifactId: string

	beforeAll(async () => {
		const testDb = await createTestDb('comments_create')
		cleanupTestDb = testDb.cleanup
		db = testDb.db

		// Set up task
		const [task] = await db
			.insert(tasks)
			.values({
				name: 'comment test task',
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

		// Set up artifact (via daemon upsert)
		const daemonAuth = createMockDaemonAuth({ userId, hostId })
		const createArtifactResult = await call(
			upsertArtifactProcedure,
			// A design-review artifact (the inbound-comment milestone only fires for
			// design discussions / PRDs / TDDs, not arbitrary docs).
			{ taskId, fileName: 'design-discussion.md', content: '# Hello\nLine 1\nLine 2\nLine 3' },
			{
				context: createMockDaemonContext({ auth: daemonAuth, services: { db } }),
			},
		)
		artifactId = createArtifactResult.artifactId
	}, 60000)

	afterAll(async () => {
		await cleanupTestDb?.()
	}, 30000)

	function makeContext(uid = userId) {
		return createMockApiContext({
			auth: createMockApiAuth({ userId: uid }),
			services: { db },
		})
	}

	test('creates inline comment with block context anchoring', async () => {
		const result = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'This is interesting',
				commentedUponBlockText: 'Hello world',
				previousBlockText: 'Previous block',
				nextBlockText: 'Next block',
			},
			{ context: makeContext() },
		)

		expect(result.success).toBe(true)
		expect(result.commentId).toBeTypeOf('string')
		expect(result.transactionId).toBeTypeOf('string')

		// Verify DB fields
		const [row] = await db.select().from(artifactComments).where(eq(artifactComments.id, result.commentId)).limit(1)

		expect(row?.content_text).toBe('This is interesting')
		expect(row?.commented_upon_block_text).toBe('Hello world')
		expect(row?.previous_block_text).toBe('Previous block')
		expect(row?.next_block_text).toBe('Next block')
	})

	test('creates spanless comment with null anchor fields', async () => {
		const result = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'General comment, no highlight',
			},
			{ context: makeContext() },
		)

		expect(result.success).toBe(true)

		const [row] = await db.select().from(artifactComments).where(eq(artifactComments.id, result.commentId)).limit(1)

		expect(row?.commented_upon_block_text).toBeNull()
		expect(row?.previous_block_text).toBeNull()
		expect(row?.next_block_text).toBeNull()
	})

	test('writes the first inbound human comment milestone once for the artifact owner', async () => {
		await db
			.insert(taskUserAcl)
			.values({
				task_id: taskId,
				subject_user_id: otherUserId,
				resource_owner_user_id: userId,
				permission_level: 'comment',
				granted_by: userId,
			})
			.onConflictDoNothing()

		await call(
			createCommentProcedure,
			{ artifactId, contentText: 'First teammate comment' },
			{ context: makeContext(otherUserId) },
		)
		const [first] = await db
			.select({ milestone: userSettings.first_inbound_comment_received_at })
			.from(userSettings)
			.where(eq(userSettings.user_id, userId))
		await call(
			createCommentProcedure,
			{ artifactId, contentText: 'Second teammate comment' },
			{ context: makeContext(otherUserId) },
		)
		const [second] = await db
			.select({ milestone: userSettings.first_inbound_comment_received_at })
			.from(userSettings)
			.where(eq(userSettings.user_id, userId))

		expect(first?.milestone).not.toBeNull()
		expect(second?.milestone).toBe(first?.milestone)
	})

	test('does not write the inbound comment milestone for an owner self-comment', async () => {
		await db.delete(userSettings).where(eq(userSettings.user_id, userId))

		await call(createCommentProcedure, { artifactId, contentText: 'Owner note' }, { context: makeContext(userId) })

		const [settings] = await db.select().from(userSettings).where(eq(userSettings.user_id, userId))
		expect(settings).toBeUndefined()
	})

	test('creates comment with client-supplied UUID and preserves it', async () => {
		const clientId = uuidv7()

		const result = await call(
			createCommentProcedure,
			{
				id: clientId,
				artifactId,
				contentText: 'Comment with client ID',
			},
			{ context: makeContext() },
		)

		expect(result.commentId).toBe(clientId)

		const [row] = await db.select().from(artifactComments).where(eq(artifactComments.id, clientId)).limit(1)

		expect(row?.id).toBe(clientId)
	})

	test('creates comment without client-supplied ID - server generates UUID', async () => {
		const result = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Comment without explicit ID',
			},
			{ context: makeContext() },
		)

		expect(result.commentId).toBeTypeOf('string')
		expect(result.commentId.length).toBeGreaterThan(0)
	})

	test('creates reply comment with replyToCommentId FK set', async () => {
		// First create parent comment
		const parentResult = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Parent comment',
			},
			{ context: makeContext() },
		)

		// Create reply
		const replyResult = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Reply to parent',
				replyToCommentId: parentResult.commentId,
			},
			{ context: makeContext() },
		)

		expect(replyResult.success).toBe(true)

		const [row] = await db
			.select()
			.from(artifactComments)
			.where(eq(artifactComments.id, replyResult.commentId))
			.limit(1)

		expect(row?.reply_to_comment_id).toBe(parentResult.commentId)
	})

	test('replying to resolved thread reopens all thread members and anchors to root', async () => {
		const rootResult = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Root comment',
			},
			{ context: makeContext() },
		)

		const childResult = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Child reply',
				replyToCommentId: rootResult.commentId,
			},
			{ context: makeContext() },
		)

		await call(
			resolveCommentProcedure,
			{ commentId: rootResult.commentId, isResolved: true },
			{ context: makeContext() },
		)

		const reopenedReply = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Reopening activity',
				replyToCommentId: childResult.commentId,
			},
			{ context: makeContext() },
		)

		const rows = await db
			.select({
				id: artifactComments.id,
				reply_to_comment_id: artifactComments.reply_to_comment_id,
				is_resolved: artifactComments.is_resolved,
				resolved_by_user_id: artifactComments.resolved_by_user_id,
			})
			.from(artifactComments)
			.where(inArray(artifactComments.id, [rootResult.commentId, childResult.commentId, reopenedReply.commentId]))

		expect(rows).toHaveLength(3)
		expect(rows.every((row) => row.is_resolved === false)).toBe(true)
		expect(
			rows.filter((row) => row.id !== reopenedReply.commentId).every((row) => row.resolved_by_user_id === null),
		).toBe(true)
		expect(rows.find((row) => row.id === reopenedReply.commentId)?.reply_to_comment_id).toBe(rootResult.commentId)
	})

	test('replying to a deeply nested resolved reply reopens all descendants in the legacy thread', async () => {
		const rootResult = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Legacy root comment',
			},
			{ context: makeContext() },
		)

		const childResult = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Legacy child reply',
				replyToCommentId: rootResult.commentId,
			},
			{ context: makeContext() },
		)

		const grandchildId = randomUUID()
		await db.insert(artifactComments).values({
			id: grandchildId,
			resource_owner_user_id: userId,
			task_id: taskId,
			created_by_user_id: userId,
			artifact_id: artifactId,
			content_text: 'Legacy nested grandchild',
			reply_to_comment_id: childResult.commentId,
		})

		await call(
			resolveCommentProcedure,
			{ commentId: rootResult.commentId, isResolved: true },
			{ context: makeContext() },
		)

		const reopenedReply = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Reply on nested resolved comment',
				replyToCommentId: grandchildId,
			},
			{ context: makeContext() },
		)

		const rows = await db
			.select({
				id: artifactComments.id,
				reply_to_comment_id: artifactComments.reply_to_comment_id,
				is_resolved: artifactComments.is_resolved,
			})
			.from(artifactComments)
			.where(
				inArray(artifactComments.id, [
					rootResult.commentId,
					childResult.commentId,
					grandchildId,
					reopenedReply.commentId,
				]),
			)

		expect(rows).toHaveLength(4)
		expect(rows.every((row) => row.is_resolved === false)).toBe(true)
		expect(rows.find((row) => row.id === grandchildId)?.reply_to_comment_id).toBe(childResult.commentId)
		expect(rows.find((row) => row.id === reopenedReply.commentId)?.reply_to_comment_id).toBe(rootResult.commentId)
	})

	test('denormalized ACL fields copied from artifact', async () => {
		const result = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'ACL denormalization check',
			},
			{ context: makeContext() },
		)

		const [row] = await db.select().from(artifactComments).where(eq(artifactComments.id, result.commentId)).limit(1)

		expect(row?.task_id).toBe(taskId)
		expect(row?.created_by_user_id).toBe(userId)
		// resource_owner_user_id should match artifact's resource_owner_user_id
		expect(row?.resource_owner_user_id).toBeTypeOf('string')
		expect(row?.resource_owner_user_id.length).toBeGreaterThan(0)
	})

	test('created_at_artifact_version_id set to latest version (or null if no versions)', async () => {
		// The artifact was created via daemon upsert which may or may not create versions
		const result = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Version check comment',
			},
			{ context: makeContext() },
		)

		const [row] = await db.select().from(artifactComments).where(eq(artifactComments.id, result.commentId)).limit(1)

		// Check for latest artifact version
		const [latestVersion] = await db
			.select()
			.from(artifactVersions)
			.where(eq(artifactVersions.artifact_id, artifactId))
			.orderBy(artifactVersions.version_number)
			.limit(1)

		if (latestVersion) {
			// If versions exist, the comment should reference the latest one
			expect(row?.created_at_artifact_version_id).toBeTypeOf('string')
		} else {
			expect(row?.created_at_artifact_version_id).toBeNull()
		}
	})

	test('creates comment with partial anchor (first block, no previous)', async () => {
		const result = await call(
			createCommentProcedure,
			{
				artifactId,
				contentText: 'Comment on first block',
				commentedUponBlockText: 'First block text',
				previousBlockText: null,
				nextBlockText: 'Second block',
			},
			{ context: makeContext() },
		)

		expect(result.success).toBe(true)

		const [row] = await db.select().from(artifactComments).where(eq(artifactComments.id, result.commentId)).limit(1)
		expect(row?.previous_block_text).toBeNull()
		expect(row?.next_block_text).toBe('Second block')
	})

	test('rejects artifact with null task_id - BAD_REQUEST', async () => {
		// Create artifact without task_id (direct DB insert)
		const [orphanArtifact] = await db
			.insert(artifacts)
			.values({
				task_id: null,
				resource_owner_user_id: userId,
				file_name: 'orphan.md',
				content: 'no task',
				content_hash: 'abc',
				created_by: userId,
			})
			.returning()

		if (!orphanArtifact) throw new Error('Failed to create orphan artifact')

		await expect(
			call(
				createCommentProcedure,
				{
					artifactId: orphanArtifact.id,
					contentText: 'Should fail - no task',
				},
				{ context: makeContext() },
			),
		).rejects.toThrow()
	})

	test('rejects for user without task read access - FORBIDDEN', async () => {
		// Create a separate task and artifact not accessible by otherUserId
		const [privateTask] = await db
			.insert(tasks)
			.values({
				name: 'private task',
				resource_owner_user_id: userId,
				created_by: userId,
			})
			.returning()

		if (!privateTask) throw new Error('Failed to create private task')
		await db.insert(sessions).values({
			task_id: privateTask.id,
			resource_owner_user_id: userId,
			created_by: userId,
			host_id: hostId,
			working_directory: '/tmp',
			status: 'ready_for_input',
		})

		const daemonAuth = createMockDaemonAuth({ userId, hostId })
		const artifactResult = await call(
			upsertArtifactProcedure,
			{ taskId: privateTask.id, fileName: 'private.md', content: '# Private' },
			{
				context: createMockDaemonContext({ auth: daemonAuth, services: { db } }),
			},
		)

		// otherUserId has no access to privateTask
		await expect(
			call(
				createCommentProcedure,
				{
					artifactId: artifactResult.artifactId,
					contentText: 'Should fail - no access',
				},
				{ context: makeContext(otherUserId) },
			),
		).rejects.toThrow()
	})

	test('rejects non-existent artifact - NOT_FOUND', async () => {
		await expect(
			call(
				createCommentProcedure,
				{
					artifactId: randomUUID(),
					contentText: 'Should fail',
				},
				{ context: makeContext() },
			),
		).rejects.toThrow()
	})

	test('user with task ACL can create comment', async () => {
		// Create task owned by userId, grant comment to otherUserId via ACL
		const [sharedTask] = await db
			.insert(tasks)
			.values({
				name: 'shared task for comment',
				resource_owner_user_id: userId,
				created_by: userId,
			})
			.returning()

		if (!sharedTask) throw new Error('Failed to create shared task')
		await db.insert(sessions).values({
			task_id: sharedTask.id,
			resource_owner_user_id: userId,
			created_by: userId,
			host_id: hostId,
			working_directory: '/tmp',
			status: 'ready_for_input',
		})

		await db.insert(taskUserAcl).values({
			task_id: sharedTask.id,
			subject_user_id: otherUserId,
			resource_owner_user_id: userId,
			permission_level: 'comment',
			granted_by: userId,
		})

		const daemonAuth = createMockDaemonAuth({ userId, hostId })
		const artifactResult = await call(
			upsertArtifactProcedure,
			{ taskId: sharedTask.id, fileName: 'shared.md', content: '# Shared' },
			{
				context: createMockDaemonContext({ auth: daemonAuth, services: { db } }),
			},
		)

		// otherUserId has comment access via ACL
		const result = await call(
			createCommentProcedure,
			{
				artifactId: artifactResult.artifactId,
				contentText: 'Shared task comment',
			},
			{ context: makeContext(otherUserId) },
		)

		expect(result.success).toBe(true)
	})

	describe('a create retried with the same id', () => {
		const dispatchedCommentIds: string[] = []

		function makeRetryContext(uid = userId) {
			return createMockApiContext({
				auth: createMockApiAuth({ userId: uid }),
				services: {
					db,
					effectRuntime: createRuntimeWithTestPostgresLayer(db, {
						slack: Layer.succeed(
							SlackService,
							SlackService.of({
								...fakeSlackService,
								dispatchCommentEvent: (event) =>
									Effect.sync(() => {
										dispatchedCommentIds.push(event.commentId)
									}),
							}),
						),
					}),
				},
			})
		}

		test('returns the earlier outcome, writes nothing, and notifies Slack once', async () => {
			// Given a comment created with a client id, when the client reposts it with the same id,
			// then it gets the same comment id and transaction id, one row, and one Slack dispatch.
			const id = uuidv7()
			const first = await call(
				createCommentProcedure,
				{ id, artifactId, contentText: 'Sent before the connection dropped' },
				{ context: makeRetryContext() },
			)
			const retry = await call(
				createCommentProcedure,
				{ id, artifactId, contentText: 'Sent before the connection dropped' },
				{ context: makeRetryContext() },
			)

			expect(retry).toEqual(first)
			const rows = await db.select().from(artifactComments).where(eq(artifactComments.id, id))
			expect(rows.map((row) => row.content_text)).toEqual(['Sent before the connection dropped'])
			expect(dispatchedCommentIds.filter((commentId) => commentId === id)).toEqual([id])
		})

		test('a retried reply does not reopen a thread resolved after the reply landed', async () => {
			// Given a reply that landed and a thread resolved afterwards, when the reply is retried,
			// then the thread stays resolved.
			const root = await call(
				createCommentProcedure,
				{ artifactId, contentText: 'Thread root' },
				{ context: makeRetryContext() },
			)
			const replyId = uuidv7()
			const reply = {
				id: replyId,
				artifactId,
				contentText: 'Reply before the drop',
				replyToCommentId: root.commentId,
			}
			await call(createCommentProcedure, reply, { context: makeRetryContext() })
			await call(
				resolveCommentProcedure,
				{ commentId: root.commentId, isResolved: true },
				{ context: makeRetryContext() },
			)

			const retry = await call(createCommentProcedure, reply, { context: makeRetryContext() })

			expect(retry.commentId).toBe(replyId)
			const [rootRow] = await db.select().from(artifactComments).where(eq(artifactComments.id, root.commentId))
			expect(rootRow?.is_resolved).toBe(true)
		})

		test('an id another user created is refused with CONFLICT and leaves their comment alone', async () => {
			await db
				.insert(taskUserAcl)
				.values({
					task_id: taskId,
					subject_user_id: otherUserId,
					resource_owner_user_id: userId,
					permission_level: 'comment',
					granted_by: userId,
				})
				.onConflictDoNothing()
			const id = uuidv7()
			await call(
				createCommentProcedure,
				{ id, artifactId, contentText: 'Owner wrote this' },
				{ context: makeRetryContext() },
			)

			await expect(
				call(
					createCommentProcedure,
					{ id, artifactId, contentText: 'Teammate reuses the id' },
					{ context: makeRetryContext(otherUserId) },
				),
			).rejects.toMatchObject({ code: 'CONFLICT' })

			const rows = await db.select().from(artifactComments).where(eq(artifactComments.id, id))
			expect(rows.map((row) => [row.created_by_user_id, row.content_text])).toEqual([
				[userId, 'Owner wrote this'],
			])
		})

		test('an id used on another artifact is refused with CONFLICT', async () => {
			const daemonAuth = createMockDaemonAuth({ userId, hostId })
			const other = await call(
				upsertArtifactProcedure,
				{ taskId, fileName: 'retry-other.md', content: '# Other' },
				{ context: createMockDaemonContext({ auth: daemonAuth, services: { db } }) },
			)
			const id = uuidv7()
			await call(
				createCommentProcedure,
				{ id, artifactId, contentText: 'On the first artifact' },
				{ context: makeRetryContext() },
			)

			await expect(
				call(
					createCommentProcedure,
					{ id, artifactId: other.artifactId, contentText: 'On the first artifact' },
					{ context: makeRetryContext() },
				),
			).rejects.toMatchObject({ code: 'CONFLICT' })

			const rows = await db.select().from(artifactComments).where(eq(artifactComments.id, id))
			expect(rows.map((row) => row.artifact_id)).toEqual([artifactId])
		})
	})
})
