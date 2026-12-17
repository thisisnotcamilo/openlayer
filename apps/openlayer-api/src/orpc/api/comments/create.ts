import { ORPCError } from '@orpc/contract'
import { Effect } from 'effect'

import { ArtifactComments } from '../../../effects/services/artifact-comments/artifact-comments'
import { apiBase } from '../../base'

export const createCommentProcedure = apiBase.comments.create.handler(async ({ input, context, errors }) => {
	const { userId } = context.auth
	return context.services.effectRuntime.runPromise(
		Effect.gen(function* () {
			const artifactComments = yield* ArtifactComments
			const result = yield* artifactComments
				.create({
					...input,
					userInfo: { userId, createdByAgent: false },
				})
				.pipe(
					Effect.catchTags({
						ArtifactCommentNotFound: (error) =>
							Effect.fail(errors.NOT_FOUND({ data: { message: error.message } })),
						ArtifactCommentInvalid: (error) =>
							Effect.fail(errors.BAD_REQUEST({ data: { message: error.message } })),
						ArtifactCommentInvalidInput: (error) =>
							Effect.fail(errors.BAD_REQUEST({ data: { message: error.message } })),
						ArtifactCommentInvalidRow: () => Effect.fail(errors.INTERNAL_SERVER_ERROR()),
						ArtifactCommentForbidden: (error) =>
							Effect.fail(errors.FORBIDDEN({ data: { message: error.message } })),
						ArtifactCommentIdAmbiguous: (error) =>
							Effect.fail(errors.BAD_REQUEST({ data: { message: error.message } })),
						// Undeclared, like the CONFLICT of sessions.v2.continue, so the contract stays unchanged.
						ArtifactCommentIdTaken: (error) =>
							Effect.fail(new ORPCError('CONFLICT', { message: error.message })),
						ArtifactCommentsUnavailable: (error) =>
							Effect.fail(
								error.retryable ? errors.SERVICE_UNAVAILABLE() : errors.INTERNAL_SERVER_ERROR(),
							),
					}),
				)
			return { success: result.success, commentId: result.commentId, transactionId: result.transactionId }
		}),
	)
})
