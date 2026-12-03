import { Effect } from 'effect'

import type { PostgresDbQueryError, PostgresDbTransactionError } from './postgres-db.errors'

type PostgresDbError = PostgresDbQueryError | PostgresDbTransactionError

export function mapPostgresErrorToResponse<TServiceUnavailable, TInternalError>(
	error: PostgresDbError,
	errors: {
		SERVICE_UNAVAILABLE: () => TServiceUnavailable
		INTERNAL_SERVER_ERROR: () => TInternalError
	},
): Effect.Effect<never, TServiceUnavailable | TInternalError> {
	return Effect.fail(error.retryable ? errors.SERVICE_UNAVAILABLE() : errors.INTERNAL_SERVER_ERROR())
}
