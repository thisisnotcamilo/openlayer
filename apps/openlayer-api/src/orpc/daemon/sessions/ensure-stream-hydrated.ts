import { loadDaemonRunsSession } from '@openlayer/db/authz'
import { Clock, Effect } from 'effect'

import { DurableStreamSessionService } from '../../../effects/services/durable-streams/streams'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { logger } from '../../../logger'
import { effectOrpcDaemonBase } from '../../effect-base'

export const ensureStreamHydratedProcedure = effectOrpcDaemonBase.sessions.ensureStreamHydrated.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const nowMillis = yield* Clock.currentTimeMillis
	const runsSession = yield* postgres
		.run(() => loadDaemonRunsSession(postgres.client, input.sessionId, context.auth, nowMillis))
		.pipe(Effect.catchTag('PostgresDbQueryError', (error) => mapPostgresErrorToResponse(error, errors)))
	if (!runsSession) return yield* Effect.fail(errors.NOT_FOUND())
	const durableStreams = yield* DurableStreamSessionService
	const auth = {
		userId: context.auth.userId,
	}
	yield* Effect.annotateCurrentSpan({
		session_id: input.sessionId,
		user_id: auth.userId,
	})

	const result = yield* durableStreams.getOrHydrateSession({ sessionId: input.sessionId, auth }).pipe(
		Effect.withSpan('durable_streams.ensure_stream_hydrated', {
			attributes: {
				session_id: input.sessionId,
				user_id: auth.userId,
			},
		}),
		Effect.tapError((error) =>
			Effect.sync(() => {
				logger.error(error, { error_type: 'stream_hydration', sessionId: input.sessionId, ...auth })
			}),
		),
		Effect.tapError((error) => Effect.logError(error)),
		Effect.catchTag('DurableStreamSessionUnavailableError', () => Effect.fail(errors.INTERNAL_SERVER_ERROR({}))),
	)

	yield* Effect.logInfo('Durable stream session hydrated for daemon').pipe(
		Effect.annotateLogs({
			sessionId: input.sessionId,
			userId: auth.userId,
			status: result.status,
		}),
	)

	return result
})
