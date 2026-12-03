import { Access, canResolveThread, rowsVisibleToUser, tasksVisibleTo } from '@openlayer/db/authz'
import { diffComments as diffCommentRows } from '@openlayer/db/tables/diff-comments'
import { tasks } from '@openlayer/db/tables/tasks'
import { DiffCommentAnchorSchema } from '@openlayer/db/zodschemas/diff-comment-anchor'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { Clock, Effect, Layer, Schema } from 'effect'
import { uuidv7 } from 'uuidv7'

import { findRowByIdSuffix } from '../../../lib/find-row-by-id-suffix'
import { getTransactionId, requireTaskAccess } from '../postgres/helpers'
import type { PostgresDbQueryError, PostgresDbTransactionError } from '../postgres/postgres-db.errors'
import { PostgresDb, type PostgresTransaction } from '../postgres/postgres-db.service'
import { buildDiffCommentIndex, getDiffCommentRoot, isDirectDiffCommentReply } from './diff-comment-threads'
import { DiffComments } from './diff-comments'
import {
	DiffCommentForbidden,
	DiffCommentIdAmbiguous,
	DiffCommentInvalidInput,
	DiffCommentInvalidRow,
	DiffCommentNotFound,
	DiffCommentsUnavailable,
} from './diff-comments-errors'
import {
	CreateDiffCommentInput,
	DeleteDiffCommentInput,
	EditDiffCommentInput,
	ListDiffCommentsForDaemonInput,
	ReplyToDiffCommentForDaemonInput,
	ReplyToDiffCommentInput,
	ResolveDiffCommentsInput,
	SetDiffCommentThreadResolvedInput,
	UpdateDiffCommentsForDaemonInput,
} from './diff-comments-types'

const failDiffCommentsUnavailable = <DatabaseError extends { readonly retryable: boolean }>(error: DatabaseError) => {
	const retryable = error.retryable
	return Effect.logError('Diff comments database operation failed', error).pipe(
		Effect.andThen(Effect.fail(new DiffCommentsUnavailable({ retryable }))),
	)
}

type DiffCommentOperationError =
	| DiffCommentForbidden
	| DiffCommentIdAmbiguous
	| DiffCommentInvalidInput
	| DiffCommentInvalidRow
	| DiffCommentNotFound
	| DiffCommentsUnavailable

const decodeDiffCommentInput = <S extends Schema.Top>(schema: S, input: unknown) =>
	Schema.decodeUnknownEffect(schema)(input).pipe(
		Effect.mapError(() => new DiffCommentInvalidInput({ message: 'Invalid diff comment input' })),
	)
const narrowDiffCommentDatabaseErrors = <A, R>(
	effect: Effect.Effect<A, DiffCommentOperationError | PostgresDbQueryError | PostgresDbTransactionError, R>,
) =>
	effect.pipe(
		Effect.catchTag('PostgresDbQueryError', failDiffCommentsUnavailable),
		Effect.catchTag('PostgresDbTransactionError', failDiffCommentsUnavailable),
	)

const findVisibleTask = (tx: PostgresTransaction, taskId: string, userId: string) =>
	tx
		.query(
			tx.client
				.select({ id: tasks.id, resourceOwnerUserId: tasks.resource_owner_user_id })
				.from(tasks)
				.where(and(eq(tasks.id, taskId), tasksVisibleTo({ userId })))
				.limit(1),
		)
		.pipe(Effect.map((rows) => rows[0]))

/** Locks a task before a comment write copies its current owner. */
const findVisibleTaskForUpdate = (tx: PostgresTransaction, taskId: string, userId: string) =>
	tx
		.query(
			tx.client
				.select({ id: tasks.id, resourceOwnerUserId: tasks.resource_owner_user_id })
				.from(tasks)
				.where(and(eq(tasks.id, taskId), tasksVisibleTo({ userId })))
				.limit(1)
				.for('no key update'),
		)
		.pipe(Effect.map((rows) => rows[0]))

const requireDiffCommentTaskAccess = (tx: PostgresTransaction, taskId: string, userId: string, required: Access) =>
	requireTaskAccess(tx, { taskId, userId }, required).pipe(
		Effect.catchTags({
			TaskNotFoundError: () => Effect.fail(new DiffCommentNotFound({ message: 'Task not found' })),
			TaskPermissionDeniedError: () =>
				Effect.fail(
					new DiffCommentForbidden({
						message:
							required === Access.comment
								? 'You can view this task but not comment on it.'
								: 'You need edit access to this task to do that.',
					}),
				),
		}),
	)

const findVisibleDiffComment = (tx: PostgresTransaction, commentId: string, userId: string) =>
	tx
		.query(
			tx.client
				.select()
				.from(diffCommentRows)
				.where(and(eq(diffCommentRows.id, commentId), rowsVisibleToUser(diffCommentRows, { userId })))
				.limit(1),
		)
		.pipe(Effect.map((rows) => rows[0]))

const createDiffComment = Effect.fn('diff_comments.create')(function* (rawInput: unknown) {
	const decodedInput = yield* decodeDiffCommentInput(CreateDiffCommentInput, rawInput)
	const anchor = DiffCommentAnchorSchema.safeParse(decodedInput.anchor)
	if (!anchor.success)
		return yield* Effect.fail(new DiffCommentInvalidInput({ message: 'Invalid diff comment anchor' }))
	const input = { ...decodedInput, anchor: anchor.data }
	const postgres = yield* PostgresDb
	const now = BigInt(yield* Clock.currentTimeMillis)
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const task = yield* requireDiffCommentTaskAccess(
					tx,
					input.taskId,
					input.userInfo.userId,
					Access.comment,
				)
				const commentId = input.id ?? uuidv7()
				yield* tx.query(
					tx.client.insert(diffCommentRows).values({
						id: commentId,
						resource_owner_user_id: task.resource_owner_user_id,
						task_id: input.taskId,
						created_by_user_id: input.userInfo.userId,
						content_text: input.contentText,
						content_json: input.contentJson ?? null,
						anchor_json: input.anchor,
						reply_to_comment_id: null,
						created_at: now,
						updated_at: now,
						created_by_agent: input.userInfo.createdByAgent,
					}),
				)
				return { success: true as const, commentId, transactionId: yield* getTransactionId(tx) }
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

const replyToDiffComment = Effect.fn('diff_comments.reply')(function* (rawInput: unknown) {
	const input = yield* decodeDiffCommentInput(ReplyToDiffCommentInput, rawInput)
	const postgres = yield* PostgresDb
	const now = BigInt(yield* Clock.currentTimeMillis)
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const task = yield* requireDiffCommentTaskAccess(
					tx,
					input.taskId,
					input.userInfo.userId,
					Access.comment,
				)
				const root = yield* findVisibleDiffComment(tx, input.rootCommentId, input.userInfo.userId)
				if (!root || root.task_id !== input.taskId || root.reply_to_comment_id !== null)
					return yield* Effect.fail(new DiffCommentNotFound({ message: 'Root comment not found' }))
				const commentId = input.id ?? uuidv7()
				yield* tx.query(
					tx.client
						.update(diffCommentRows)
						.set({ is_resolved: false, resolved_by_user_id: null, updated_at: now })
						.where(and(eq(diffCommentRows.id, root.id), eq(diffCommentRows.task_id, input.taskId))),
				)
				yield* tx.query(
					tx.client.insert(diffCommentRows).values({
						id: commentId,
						resource_owner_user_id: task.resource_owner_user_id,
						task_id: input.taskId,
						created_by_user_id: input.userInfo.userId,
						reply_to_comment_id: root.id,
						anchor_json: null,
						content_text: input.contentText,
						content_json: input.contentJson ?? null,
						created_at: now,
						updated_at: now,
						created_by_agent: input.userInfo.createdByAgent,
					}),
				)
				return { success: true as const, commentId, transactionId: yield* getTransactionId(tx) }
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

const editDiffComment = Effect.fn('diff_comments.edit')(function* (rawInput: unknown) {
	const input = yield* decodeDiffCommentInput(EditDiffCommentInput, rawInput)
	const postgres = yield* PostgresDb
	const now = BigInt(yield* Clock.currentTimeMillis)
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const comment = yield* findVisibleDiffComment(tx, input.commentId, input.userInfo.userId)
				if (!comment || comment.is_deleted)
					return yield* Effect.fail(new DiffCommentNotFound({ message: 'Comment not found' }))
				yield* requireDiffCommentTaskAccess(tx, comment.task_id, input.userInfo.userId, Access.comment)
				if (comment.created_by_user_id !== input.userInfo.userId)
					return yield* Effect.fail(new DiffCommentForbidden({ message: 'Only the comment author can edit' }))
				yield* tx.query(
					tx.client
						.update(diffCommentRows)
						.set({
							content_text: input.contentText,
							content_json: input.contentJson ?? null,
							updated_at: now,
						})
						.where(eq(diffCommentRows.id, comment.id)),
				)
				return { success: true as const, transactionId: yield* getTransactionId(tx) }
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

const deleteDiffComment = Effect.fn('diff_comments.delete')(function* (rawInput: unknown) {
	const input = yield* decodeDiffCommentInput(DeleteDiffCommentInput, rawInput)
	const postgres = yield* PostgresDb
	const now = BigInt(yield* Clock.currentTimeMillis)
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const comment = yield* findVisibleDiffComment(tx, input.commentId, input.userInfo.userId)
				if (!comment || comment.is_deleted)
					return yield* Effect.fail(new DiffCommentNotFound({ message: 'Comment not found' }))
				yield* requireDiffCommentTaskAccess(tx, comment.task_id, input.userInfo.userId, Access.comment)
				if (comment.created_by_user_id !== input.userInfo.userId)
					return yield* Effect.fail(
						new DiffCommentForbidden({ message: 'Only the comment author can delete' }),
					)
				yield* tx.query(
					tx.client
						.update(diffCommentRows)
						.set({ is_deleted: true, updated_at: now })
						.where(eq(diffCommentRows.id, comment.id)),
				)
				return { success: true as const, transactionId: yield* getTransactionId(tx) }
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

const setDiffCommentThreadResolved = Effect.fn('diff_comments.set_thread_resolved')(function* (rawInput: unknown) {
	const input = yield* decodeDiffCommentInput(SetDiffCommentThreadResolvedInput, rawInput)
	const postgres = yield* PostgresDb
	const now = BigInt(yield* Clock.currentTimeMillis)
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const comment = yield* findVisibleDiffComment(tx, input.commentId, input.userInfo.userId)
				const root = comment?.reply_to_comment_id
					? yield* findVisibleDiffComment(tx, comment.reply_to_comment_id, input.userInfo.userId)
					: comment
				if (!root) return yield* Effect.fail(new DiffCommentNotFound({ message: 'Thread not found' }))
				const { access } = yield* requireDiffCommentTaskAccess(
					tx,
					root.task_id,
					input.userInfo.userId,
					Access.comment,
				)
				if (!canResolveThread(access, input.userInfo.userId, root.created_by_user_id))
					return yield* Effect.fail(
						new DiffCommentForbidden({ message: 'You can resolve only the threads you started.' }),
					)
				if (root.is_deleted) {
					const liveReply = yield* tx.query(
						tx.client
							.select({ id: diffCommentRows.id })
							.from(diffCommentRows)
							.where(
								and(
									eq(diffCommentRows.reply_to_comment_id, root.id),
									eq(diffCommentRows.is_deleted, false),
								),
							)
							.limit(1),
					)
					if (!liveReply[0])
						return yield* Effect.fail(new DiffCommentNotFound({ message: 'Thread not found' }))
				}
				yield* tx.query(
					tx.client
						.update(diffCommentRows)
						.set({
							is_resolved: input.isResolved,
							resolved_by_user_id: input.isResolved ? input.userInfo.userId : null,
							updated_at: now,
						})
						.where(eq(diffCommentRows.id, root.id)),
				)
				return { success: true as const, transactionId: yield* getTransactionId(tx) }
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

const resolveDiffComments = Effect.fn('diff_comments.resolve_batch')(function* (rawInput: unknown) {
	const input = yield* decodeDiffCommentInput(ResolveDiffCommentsInput, rawInput)
	const postgres = yield* PostgresDb
	const now = BigInt(yield* Clock.currentTimeMillis)
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				yield* requireDiffCommentTaskAccess(tx, input.taskId, input.userInfo.userId, Access.prompt)
				const roots = yield* tx.query(
					tx.client
						.select({ id: diffCommentRows.id, isResolved: diffCommentRows.is_resolved })
						.from(diffCommentRows)
						.where(
							and(
								eq(diffCommentRows.task_id, input.taskId),
								inArray(diffCommentRows.id, [...input.rootCommentIds]),
								isNull(diffCommentRows.reply_to_comment_id),
								eq(diffCommentRows.is_deleted, false),
							),
						),
				)
				if (roots.length !== new Set(input.rootCommentIds).size)
					return yield* Effect.fail(
						new DiffCommentNotFound({ message: 'One or more root comments were not found' }),
					)
				const ids = roots.filter((root) => !root.isResolved).map((root) => root.id)
				if (ids.length)
					yield* tx.query(
						tx.client
							.update(diffCommentRows)
							.set({ is_resolved: true, resolved_by_user_id: input.userInfo.userId, updated_at: now })
							.where(and(inArray(diffCommentRows.id, ids), eq(diffCommentRows.is_resolved, false))),
					)
				return { success: true as const, resolvedCount: ids.length, transactionId: yield* getTransactionId(tx) }
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

const projectDiffCommentForDaemon = (comment: typeof diffCommentRows.$inferSelect) => ({
	id: comment.id,
	truncatedId: comment.id.slice(-12),
	createdByUserId: comment.created_by_user_id,
	createdByAgent: comment.created_by_agent,
	contentText: comment.content_text,
	isDeleted: comment.is_deleted,
})

const listDiffCommentsForDaemon = Effect.fn('diff_comments.list_for_daemon')(function* (rawInput: unknown) {
	const input = yield* decodeDiffCommentInput(ListDiffCommentsForDaemonInput, rawInput)
	const postgres = yield* PostgresDb
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				if (!(yield* findVisibleTask(tx, input.taskId, input.userInfo.userId)))
					return yield* Effect.fail(new DiffCommentNotFound({ message: 'Task not found' }))
				const rows = yield* tx.query(
					tx.client
						.select()
						.from(diffCommentRows)
						.where(eq(diffCommentRows.task_id, input.taskId))
						.orderBy(asc(diffCommentRows.created_at), asc(diffCommentRows.id)),
				)
				const rowsById = buildDiffCommentIndex(rows)
				const comments = []
				for (const root of rows) {
					if (
						getDiffCommentRoot(root, rowsById)?.id !== root.id ||
						(!input.includeResolved && root.is_resolved)
					)
						continue
					const replies = rows.filter((row) => isDirectDiffCommentReply(row, root))
					if (root.is_deleted && !replies.some((reply) => !reply.is_deleted)) continue
					const parsed = DiffCommentAnchorSchema.safeParse(root.anchor_json)
					if (!parsed.success) {
						yield* Effect.logError('Failed to parse persisted diff comment anchor', parsed.error).pipe(
							Effect.annotateLogs({ commentId: root.id, taskId: input.taskId }),
						)
						return yield* Effect.fail(
							new DiffCommentInvalidRow({ message: `Diff comment ${root.id} has an invalid anchor` }),
						)
					}
					comments.push({
						root: projectDiffCommentForDaemon(root),
						replies: replies.map(projectDiffCommentForDaemon),
						anchor: parsed.data,
						isResolved: root.is_resolved,
					})
				}
				return { comments }
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

const replyToDiffCommentForDaemon = Effect.fn('diff_comments.reply_for_daemon')(function* (rawInput: unknown) {
	const input = yield* decodeDiffCommentInput(ReplyToDiffCommentForDaemonInput, rawInput)
	const postgres = yield* PostgresDb
	const now = BigInt(yield* Clock.currentTimeMillis)
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const task = yield* findVisibleTaskForUpdate(tx, input.taskId, input.userInfo.userId)
				if (!task) return yield* Effect.fail(new DiffCommentNotFound({ message: 'Task not found' }))
				const rows = yield* tx.query(
					tx.client.select().from(diffCommentRows).where(eq(diffCommentRows.task_id, input.taskId)),
				)
				const match = findRowByIdSuffix(rows, input.truncatedCommentId)
				if (match.kind === 'not_found')
					return yield* Effect.fail(new DiffCommentNotFound({ message: 'Diff comment not found' }))
				if (match.kind === 'ambiguous')
					return yield* Effect.fail(
						new DiffCommentIdAmbiguous({ message: 'Ambiguous diff comment ID suffix' }),
					)
				const root = getDiffCommentRoot(match.row, buildDiffCommentIndex(rows))
				if (!root)
					return yield* Effect.fail(new DiffCommentNotFound({ message: 'Diff comment thread not found' }))
				const commentId = uuidv7()
				yield* tx.query(
					tx.client
						.update(diffCommentRows)
						.set({ is_resolved: false, resolved_by_user_id: null, updated_at: now })
						.where(and(eq(diffCommentRows.id, root.id), eq(diffCommentRows.task_id, input.taskId))),
				)
				yield* tx.query(
					tx.client.insert(diffCommentRows).values({
						id: commentId,
						resource_owner_user_id: task.resourceOwnerUserId,
						task_id: input.taskId,
						created_by_user_id: input.userInfo.userId,
						reply_to_comment_id: root.id,
						anchor_json: null,
						content_text: input.contentText,
						content_json: null,
						created_at: now,
						updated_at: now,
						created_by_agent: input.userInfo.createdByAgent,
					}),
				)
				return {
					success: true as const,
					commentId,
					parentCommentId: root.id,
					transactionId: yield* getTransactionId(tx),
				}
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

const updateDiffCommentsForDaemon = Effect.fn('diff_comments.update_batch_for_daemon')(function* (rawInput: unknown) {
	const input = yield* decodeDiffCommentInput(UpdateDiffCommentsForDaemonInput, rawInput)
	const postgres = yield* PostgresDb
	const now = BigInt(yield* Clock.currentTimeMillis)
	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				if (!(yield* findVisibleTask(tx, input.taskId, input.userInfo.userId)))
					return yield* Effect.fail(new DiffCommentNotFound({ message: 'Task not found' }))
				const rows = yield* tx.query(
					tx.client.select().from(diffCommentRows).where(eq(diffCommentRows.task_id, input.taskId)),
				)
				const index = buildDiffCommentIndex(rows)
				const roots = new Set<string>()
				const deletes = new Set<string>()
				const updated = []
				const failed: Array<{ truncatedId: string; reason: 'not_found' | 'ambiguous' | 'forbidden' }> = []
				for (const truncatedId of input.truncatedCommentIds) {
					const match = findRowByIdSuffix(rows, truncatedId)
					if (match.kind !== 'found') {
						failed.push({ truncatedId, reason: match.kind })
						continue
					}
					if (input.deleted && match.row.created_by_user_id !== input.userInfo.userId) {
						failed.push({ truncatedId, reason: 'forbidden' })
						continue
					}
					if (input.resolved !== undefined) {
						const root = getDiffCommentRoot(match.row, index)
						if (
							!root ||
							(root.is_deleted &&
								!rows.some((row) => isDirectDiffCommentReply(row, root) && !row.is_deleted))
						) {
							failed.push({ truncatedId, reason: 'not_found' })
							continue
						}
						roots.add(root.id)
					}
					if (input.deleted) deletes.add(match.row.id)
					updated.push({ truncatedId, commentId: match.row.id })
				}
				if (input.resolved !== undefined && roots.size)
					yield* tx.query(
						tx.client
							.update(diffCommentRows)
							.set({
								is_resolved: input.resolved,
								resolved_by_user_id: input.resolved ? input.userInfo.userId : null,
								updated_at: now,
							})
							.where(
								and(inArray(diffCommentRows.id, [...roots]), eq(diffCommentRows.task_id, input.taskId)),
							),
					)
				if (input.deleted && deletes.size)
					yield* tx.query(
						tx.client
							.update(diffCommentRows)
							.set({ is_deleted: true, updated_at: now })
							.where(
								and(
									inArray(diffCommentRows.id, [...deletes]),
									eq(diffCommentRows.created_by_user_id, input.userInfo.userId),
									eq(diffCommentRows.task_id, input.taskId),
								),
							),
					)
				return { success: updated.length > 0, updated, failed, transactionId: yield* getTransactionId(tx) }
			}),
		)
		.pipe(narrowDiffCommentDatabaseErrors)
})

export const DiffCommentsLive: Layer.Layer<DiffComments, never, PostgresDb> = Layer.succeed(
	DiffComments,
	DiffComments.of({
		create: createDiffComment,
		reply: replyToDiffComment,
		edit: editDiffComment,
		delete: deleteDiffComment,
		setThreadResolved: setDiffCommentThreadResolved,
		resolveBatch: resolveDiffComments,
		listForDaemon: listDiffCommentsForDaemon,
		replyForDaemon: replyToDiffCommentForDaemon,
		updateBatchForDaemon: updateDiffCommentsForDaemon,
	}),
)
