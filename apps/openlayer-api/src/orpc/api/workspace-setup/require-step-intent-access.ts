import { Access, loadUserRunsHost } from '@openlayer/db/authz'
import { Data, Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { requireTaskAccess } from '../../../effects/services/postgres/helpers'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'

class HostNotRunByCallerError extends Data.TaggedError('HostNotRunByCallerError') {}

/** A step intent changes what runs on a host, so the caller must prompt the task and run a daemon on that host. */
export const requireStepIntentAccess = <TNotFound, TServiceUnavailable, TInternalError>(
	input: { taskId: string; hostId: string },
	userId: string,
	errors: {
		NOT_FOUND: () => TNotFound
		SERVICE_UNAVAILABLE: () => TServiceUnavailable
		INTERNAL_SERVER_ERROR: () => TInternalError
	},
) =>
	Effect.gen(function* () {
		const postgres = yield* PostgresDb
		yield* postgres
			.transaction((tx) =>
				Effect.gen(function* () {
					yield* requireTaskAccess(tx, { taskId: input.taskId, userId }, Access.prompt)
					if (!(yield* tx.run(() => loadUserRunsHost(tx.client, input.hostId, userId)))) {
						return yield* Effect.fail(new HostNotRunByCallerError())
					}
				}),
			)
			.pipe(
				Effect.asVoid,
				Effect.tapError((error) => Effect.logError(error)),
				Effect.catchTags({
					TaskNotFoundError: () => Effect.fail(errors.NOT_FOUND()),
					TaskPermissionDeniedError: () => Effect.fail(errors.NOT_FOUND()),
					HostNotRunByCallerError: () => Effect.fail(errors.NOT_FOUND()),
					PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
					PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
				}),
			)
	})
