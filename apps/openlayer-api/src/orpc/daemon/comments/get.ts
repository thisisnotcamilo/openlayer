import { loadDaemonWorksOnTask } from '@openlayer/db/authz'
import { Effect } from 'effect'

import { ArtifactComments } from '../../../effects/services/artifact-comments/artifact-comments'
import { daemonBase } from '../../base'

export const getCommentsProcedure = daemonBase.comments.get.handler(async ({ input, context, errors }) => {
	const { userId } = context.auth
	if (!(await loadDaemonWorksOnTask(context.services.db, input.taskId, context.auth)))
		throw errors.NOT_FOUND({ data: { message: 'Task not found' } })
	return context.services.effectRuntime.runPromise(
		Effect.gen(function* () {
			const artifactComments = yield* ArtifactComments
			const result = yield* artifactComments
				.listForDaemon({
					...input,
					userInfo: { userId, createdByAgent: true },
				})
				.pipe(
					Effect.catchTags({
						ArtifactCommentNotFound: (error) => {
							const data: { message: string } = { message: error.message }
							if (!error.validArtifacts) return Effect.fail(errors.NOT_FOUND({ data }))
							return Effect.fail(
								errors.NOT_FOUND({
									data: { ...data, validArtifacts: [...error.validArtifacts] },
								}),
							)
						},
						ArtifactCommentInvalid: (error) =>
							Effect.fail(errors.BAD_REQUEST({ data: { message: error.message } })),
						ArtifactCommentInvalidInput: (error) =>
							Effect.fail(errors.BAD_REQUEST({ data: { message: error.message } })),
						ArtifactCommentInvalidRow: () => Effect.fail(errors.INTERNAL_SERVER_ERROR()),
						ArtifactCommentForbidden: (error) =>
							Effect.fail(errors.FORBIDDEN({ data: { message: error.message } })),
						ArtifactCommentIdAmbiguous: (error) =>
							Effect.fail(errors.BAD_REQUEST({ data: { message: error.message } })),
						ArtifactCommentsUnavailable: (error) =>
							Effect.fail(
								error.retryable ? errors.SERVICE_UNAVAILABLE() : errors.INTERNAL_SERVER_ERROR(),
							),
					}),
				)
			return { ...result, comments: [...result.comments] }
		}),
	)
})
