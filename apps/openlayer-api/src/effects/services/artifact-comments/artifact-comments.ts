import type { Identity } from '@openlayer/identity'
import { Context, type Effect } from 'effect'
import type { HttpClient } from 'effect/http/HttpClient'

import type { PostgresDb } from '../postgres/postgres-db.service'
import type { SlackService } from '../slack/slack.service'
import type {
	ArtifactCommentForbidden,
	ArtifactCommentIdAmbiguous,
	ArtifactCommentIdTaken,
	ArtifactCommentInvalid,
	ArtifactCommentInvalidInput,
	ArtifactCommentInvalidRow,
	ArtifactCommentNotFound,
	ArtifactCommentsUnavailable,
} from './artifact-comments-errors'
import type {
	ArtifactCommentsForDaemon,
	ArtifactCommentsForUser,
	ArtifactDaemonReplyResult,
	CommentMutationResult,
	CreateArtifactCommentResult,
	DaemonBatchResult,
	ResolveArtifactCommentsResult,
} from './artifact-comments-types'

type ArtifactCommentError =
	| ArtifactCommentNotFound
	| ArtifactCommentForbidden
	| ArtifactCommentIdAmbiguous
	| ArtifactCommentInvalid
	| ArtifactCommentInvalidInput
	| ArtifactCommentInvalidRow
	| ArtifactCommentsUnavailable

type ArtifactCommentRequirements = PostgresDb | Identity | SlackService | HttpClient

export class ArtifactComments extends Context.Service<
	ArtifactComments,
	{
		readonly create: (
			input: unknown,
		) => Effect.Effect<
			CreateArtifactCommentResult,
			ArtifactCommentError | ArtifactCommentIdTaken,
			ArtifactCommentRequirements
		>
		readonly list: (
			input: unknown,
		) => Effect.Effect<ArtifactCommentsForUser, ArtifactCommentError, ArtifactCommentRequirements>
		readonly reply: (
			input: unknown,
		) => Effect.Effect<ArtifactDaemonReplyResult, ArtifactCommentError, ArtifactCommentRequirements>
		readonly edit: (
			input: unknown,
		) => Effect.Effect<CommentMutationResult, ArtifactCommentError, ArtifactCommentRequirements>
		readonly delete: (
			input: unknown,
		) => Effect.Effect<CommentMutationResult, ArtifactCommentError, ArtifactCommentRequirements>
		readonly setThreadResolved: (
			input: unknown,
		) => Effect.Effect<ResolveArtifactCommentsResult, ArtifactCommentError, ArtifactCommentRequirements>
		readonly resolveAll: (
			input: unknown,
		) => Effect.Effect<ResolveArtifactCommentsResult, ArtifactCommentError, ArtifactCommentRequirements>
		readonly resolveBatch: (
			input: unknown,
		) => Effect.Effect<ResolveArtifactCommentsResult, ArtifactCommentError, ArtifactCommentRequirements>
		readonly listForDaemon: (
			input: unknown,
		) => Effect.Effect<ArtifactCommentsForDaemon, ArtifactCommentError, ArtifactCommentRequirements>
		readonly replyForDaemon: (
			input: unknown,
		) => Effect.Effect<ArtifactDaemonReplyResult, ArtifactCommentError, ArtifactCommentRequirements>
		readonly updateBatchForDaemon: (
			input: unknown,
		) => Effect.Effect<
			DaemonBatchResult<'not_found' | 'ambiguous' | 'forbidden'>,
			ArtifactCommentError,
			ArtifactCommentRequirements
		>
	}
>()('ArtifactComments') {}
