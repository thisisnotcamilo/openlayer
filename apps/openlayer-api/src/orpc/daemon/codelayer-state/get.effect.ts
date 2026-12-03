import { loadDaemonRunsSession } from '@openlayer/db/authz'
import { codelayerAgentState } from '@openlayer/db/tables/codelayer-agent-state'
import { eq } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'

export const getCodelayerStateEffectProcedure = effectOrpcDaemonBase.codelayerState.get.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const nowMillis = yield* Clock.currentTimeMillis
	const runsSession = yield* postgres
		.run(() => loadDaemonRunsSession(postgres.client, input.sessionId, context.auth, nowMillis))
		.pipe(Effect.catchTags({ PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors) }))
	if (!runsSession) return yield* Effect.fail(errors.NOT_FOUND())

	const state = yield* postgres
		.query(
			postgres.client
				.select({ state: codelayerAgentState.state })
				.from(codelayerAgentState)
				.where(eq(codelayerAgentState.session_id, input.sessionId))
				.limit(1),
		)
		.pipe(
			Effect.map(([row]) => (row?.state ?? null) as Record<string, unknown> | null),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	yield* Effect.logInfo('Codelayer agent state fetched').pipe(
		Effect.annotateLogs({ sessionId: input.sessionId, found: state !== null }),
	)

	return state
})
