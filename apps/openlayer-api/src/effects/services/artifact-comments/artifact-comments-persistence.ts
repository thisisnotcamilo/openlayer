import { commentAuthor, type ArtifactCommentAuthor } from '@openlayer/db/artifact-comment-author'
import { Access } from '@openlayer/db/authz'
import { artifactComments as commentRows } from '@openlayer/db/tables/artifact-comments'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { ArtifactCommentAnchorSchema } from '@openlayer/db/zodschemas/artifact-comment-anchor'
import { and, eq } from 'drizzle-orm'
import { Effect, Schema } from 'effect'

import { resolveUserDisplayNames } from '../../../identity'
import { requireTaskAccess, requireTaskReadPermission } from '../postgres/helpers'
import type { PostgresDbQueryError, PostgresDbTransactionError } from '../postgres/postgres-db.errors'
import type { PostgresTransaction } from '../postgres/postgres-db.service'
import { buildArtifactCommentThreadIndex, getArtifactCommentRootId } from './artifact-comment-threads'
import {
	ArtifactCommentForbidden,
	ArtifactCommentIdAmbiguous,
	ArtifactCommentInvalid,
	ArtifactCommentInvalidInput,
	ArtifactCommentInvalidRow,
	ArtifactCommentNotFound,
	ArtifactCommentsUnavailable,
} from './artifact-comments-errors'
import type { CommentUserInfo } from './artifact-comments-types'

type ArtifactCommentOperationError =
	| ArtifactCommentForbidden
	| ArtifactCommentIdAmbiguous
	| ArtifactCommentInvalid
	| ArtifactCommentInvalidInput
	| ArtifactCommentInvalidRow
	| ArtifactCommentNotFound
	| ArtifactCommentsUnavailable

export const decodeArtifactCommentInput = <S extends Schema.Top>(schema: S, input: unknown) =>
	Schema.decodeUnknownEffect(schema)(input).pipe(
		Effect.mapError(() => new ArtifactCommentInvalidInput({ message: 'Invalid artifact comment input' })),
	)

const unavailable = <DatabaseError extends { readonly retryable: boolean }>(error: DatabaseError) =>
	Effect.logError('Artifact comments database operation failed', error).pipe(
		Effect.andThen(Effect.fail(new ArtifactCommentsUnavailable({ retryable: error.retryable }))),
	)

export const narrowArtifactCommentDatabaseErrors = <A, R>(
	effect: Effect.Effect<A, ArtifactCommentOperationError | PostgresDbQueryError | PostgresDbTransactionError, R>,
) =>
	effect.pipe(
		Effect.catchTag('PostgresDbQueryError', unavailable),
		Effect.catchTag('PostgresDbTransactionError', unavailable),
	)

export const requireTaskReadPermissionForArtifactComment = (
	tx: PostgresTransaction,
	input: { taskId: string; userInfo: CommentUserInfo },
	hiddenMessage: string,
) =>
	requireTaskReadPermission(tx, {
		taskId: input.taskId,
		userId: input.userInfo.userId,
	}).pipe(
		Effect.catchTag('TaskNotFoundError', () =>
			Effect.fail(new ArtifactCommentNotFound({ message: hiddenMessage })),
		),
	)

export const requireTaskAccessForArtifactComment = (
	tx: PostgresTransaction,
	input: { taskId: string; userInfo: CommentUserInfo },
	required: Access,
	hiddenMessage: string,
) =>
	requireTaskAccess(tx, { taskId: input.taskId, userId: input.userInfo.userId }, required).pipe(
		Effect.catchTags({
			TaskNotFoundError: () => Effect.fail(new ArtifactCommentNotFound({ message: hiddenMessage })),
			TaskPermissionDeniedError: () =>
				Effect.fail(
					new ArtifactCommentForbidden({
						message:
							required === Access.comment
								? 'You can view this task but not comment on it.'
								: 'You need edit access to this task to do that.',
					}),
				),
		}),
	)

export const findTaskArtifactByFilename = (tx: PostgresTransaction, taskId: string, filename: string) =>
	Effect.gen(function* () {
		const rows = yield* tx.query(
			tx.client
				.select()
				.from(artifacts)
				.where(and(eq(artifacts.task_id, taskId), eq(artifacts.file_name, filename)))
				.limit(1),
		)
		if (rows[0]) return rows[0]
		const available = yield* tx.query(
			tx.client.select({ fileName: artifacts.file_name }).from(artifacts).where(eq(artifacts.task_id, taskId)),
		)
		return yield* Effect.fail(
			new ArtifactCommentNotFound({
				message: 'Artifact not found',
				validArtifacts: available.map((row) => row.fileName),
			}),
		)
	})

export const selectVisibleArtifactCommentRowsInThreadOrder = (
	rows: ReadonlyArray<typeof commentRows.$inferSelect>,
	includeResolved: boolean,
) => {
	const { byId } = buildArtifactCommentThreadIndex(rows)
	const rootIds = rows
		.filter((row) => !row.reply_to_comment_id || !byId.has(row.reply_to_comment_id))
		.filter((row) => includeResolved || !row.is_resolved)
		.map((row) => row.id)
	return rootIds.flatMap((rootId) => rows.filter((row) => getArtifactCommentRootId(row.id, byId) === rootId))
}

const parseArtifactCommentAnchorContext = (comment: typeof commentRows.$inferSelect) =>
	Effect.gen(function* () {
		if (!comment.reply_to_comment_id && comment.anchor_json !== null) {
			const parsed = ArtifactCommentAnchorSchema.safeParse(comment.anchor_json)
			if (!parsed.success)
				return yield* Effect.fail(
					new ArtifactCommentInvalidRow({ message: `Artifact comment ${comment.id} has an invalid anchor` }),
				)
			return {
				quotedText: parsed.data.selectedText,
				previousBlockText: parsed.data.start.previousBlockText,
				nextBlockText: parsed.data.end.nextBlockText,
			}
		}
		return {
			quotedText: comment.commented_upon_block_text ?? null,
			previousBlockText: comment.previous_block_text ?? null,
			nextBlockText: comment.next_block_text ?? null,
		}
	})

const authorName = (author: ArtifactCommentAuthor | null, names: ReadonlyMap<string, string>) => {
	if (author?.kind === 'user') return names.get(author.userId) ?? author.userId
	return author?.guestName ?? 'Guest'
}

export const projectArtifactCommentRows = Effect.fn('artifact_comments.project')(function* (
	artifactFilename: string,
	rows: ReadonlyArray<typeof commentRows.$inferSelect>,
) {
	const names = yield* resolveUserDisplayNames([
		...new Set(rows.flatMap((row) => (row.created_by_user_id ? [row.created_by_user_id] : []))),
	])
	return {
		artifactFilename,
		comments: yield* Effect.forEach(rows, (row) =>
			parseArtifactCommentAnchorContext(row).pipe(
				Effect.map((context) => ({
					id: row.id,
					truncatedId: row.id.split('-').pop() ?? row.id,
					userName: authorName(commentAuthor(row), names),
					isResolved: row.is_resolved,
					createdByAgent: row.created_by_agent,
					contentText: row.content_text,
					...context,
					replyToCommentId: row.reply_to_comment_id ?? null,
				})),
			),
		),
	}
})

export const findArtifactCommentWithAccess = (
	tx: PostgresTransaction,
	commentId: string,
	userInfo: CommentUserInfo,
	required: Access,
) =>
	Effect.gen(function* () {
		const comment = yield* tx
			.query(tx.client.select().from(commentRows).where(eq(commentRows.id, commentId)).limit(1))
			.pipe(Effect.map((rows) => rows[0]))
		if (!comment) return yield* Effect.fail(new ArtifactCommentNotFound({ message: 'Comment not found' }))
		const task = yield* requireTaskAccessForArtifactComment(
			tx,
			{ taskId: comment.task_id, userInfo },
			required,
			'Comment not found',
		)
		return { comment, access: task.access }
	})
