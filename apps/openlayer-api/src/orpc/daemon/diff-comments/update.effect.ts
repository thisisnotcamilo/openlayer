import { daemonRunsTaskSession } from '@openlayer/db/authz'
import { Effect } from 'effect'

import { DiffComments } from '../../../effects/services/diff-comments/diff-comments'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'

export const updateDiffCommentsProcedure = effectOrpcDaemonBase.diffComments.update.effect(function* ({
	input,
	context,
	errors,
}) {
	if (input.resolved === undefined && input.deleted === undefined) {
		return yield* Effect.fail(
			errors.BAD_REQUEST({ data: { message: 'At least one of resolved or deleted must be provided' } }),
		)
	}

	const postgres = yield* PostgresDb
	const runsTask = yield* postgres
		.run(() => daemonRunsTaskSession(postgres.client, input.taskId, context.auth))
		.pipe(Effect.catchTag('PostgresDbQueryError', (error) => mapPostgresErrorToResponse(error, errors)))
	if (!runsTask) return yield* Effect.fail(errors.NOT_FOUND({ data: { message: 'Task not found' } }))
	const diffComments = yield* DiffComments
	const { userId } = context.auth
	const result = yield* diffComments
		.updateBatchForDaemon({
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
	return { ...result, updated: [...result.updated], failed: [...result.failed] }
})
