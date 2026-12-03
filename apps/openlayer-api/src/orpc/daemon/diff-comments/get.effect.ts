import { loadDaemonWorksOnTask } from '@openlayer/db/authz'
import { Effect } from 'effect'

import { DiffComments } from '../../../effects/services/diff-comments/diff-comments'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'

export const getDiffCommentsProcedure = effectOrpcDaemonBase.diffComments.get.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const worksOnTask = yield* postgres
		.run(() => loadDaemonWorksOnTask(postgres.client, input.taskId, context.auth))
		.pipe(Effect.catchTag('PostgresDbQueryError', (error) => mapPostgresErrorToResponse(error, errors)))
	if (!worksOnTask) return yield* Effect.fail(errors.NOT_FOUND({ data: { message: 'Task not found' } }))
	const diffComments = yield* DiffComments
	const { userId } = context.auth
	const result = yield* diffComments
		.listForDaemon({
			...input,
			userInfo: { userId, createdByAgent: true },
		})
		.pipe(
			Effect.catchTags({
				DiffCommentNotFound: (error) => Effect.fail(errors.NOT_FOUND({ data: { message: error.message } })),
				DiffCommentForbidden: (error) => Effect.fail(errors.FORBIDDEN({ data: { message: error.message } })),
				DiffCommentIdAmbiguous: (error) =>
					Effect.fail(errors.BAD_REQUEST({ data: { message: error.message } })),
				DiffCommentInvalidInput: (error) =>
					Effect.fail(errors.BAD_REQUEST({ data: { message: error.message } })),
				DiffCommentInvalidRow: () => Effect.fail(errors.INTERNAL_SERVER_ERROR()),
				DiffCommentsUnavailable: (error) =>
					Effect.fail(error.retryable ? errors.SERVICE_UNAVAILABLE() : errors.INTERNAL_SERVER_ERROR()),
			}),
		)
	return {
		comments: result.comments.map((thread) => ({
			...thread,
			replies: [...thread.replies],
		})),
	}
})
