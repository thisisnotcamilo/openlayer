import { loadDaemonRunsSession } from '@openlayer/db/authz'
import { codelayerAgentStateSnapshots } from '@openlayer/db/tables/codelayer-agent-state-snapshots'
import { and, eq, isNotNull, isNull } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'

export const getCodelayerStateSnapshotEffectProcedure = effectOrpcDaemonBase.codelayerState.snapshot.get.effect(
	function* ({ input, context, errors }) {
		const postgres = yield* PostgresDb
		const nowMillis = yield* Clock.currentTimeMillis
		const runsSession = yield* postgres
			.run(() => loadDaemonRunsSession(postgres.client, input.sessionId, context.auth, nowMillis))
			.pipe(Effect.catchTags({ PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors) }))
		if (!runsSession) return yield* Effect.fail(errors.NOT_FOUND())

		const state = yield* postgres
			.query(
				postgres.client
					.select({ state: codelayerAgentStateSnapshots.state })
					.from(codelayerAgentStateSnapshots)
					.where(
						and(
							eq(codelayerAgentStateSnapshots.session_id, input.sessionId),
							eq(codelayerAgentStateSnapshots.run_index, input.runIndex),
							isNotNull(codelayerAgentStateSnapshots.state),
							isNull(codelayerAgentStateSnapshots.tombstoned_at),
						),
					)
					.limit(1),
			)
			.pipe(
				Effect.map(([row]) => (row?.state ?? null) as Record<string, unknown> | null),
				Effect.tap((state) =>
					Effect.logInfo('Codelayer agent state snapshot fetched').pipe(
						Effect.annotateLogs({
							sessionId: input.sessionId,
							runIndex: input.runIndex,
							found: state !== null,
						}),
					),
				),
				Effect.tapError((e) => Effect.logError(e)),
				Effect.catchTags({
					PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				}),
			)

		return state
	},
)
