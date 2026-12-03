import { loadDaemonRunsSession } from '@openlayer/db/authz'
import { foldSessionEvents } from '@openlayer/db/tables/fold-session-events'
import { FoldSessionEventEntrySchema } from '@openlayer/openlayer-api-contract/daemon/fold-session-events'
import { asc, eq } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'

export const listFoldSessionEventsProcedure = effectOrpcDaemonBase.foldSessionEvents.list.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId, hostId } = context.auth

	const entries = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const nowMillis = yield* Clock.currentTimeMillis
				const runsSession = yield* tx.run(() =>
					loadDaemonRunsSession(tx.client, input.sessionId, { userId, hostId }, nowMillis),
				)
				if (!runsSession) {
					return yield* Effect.fail(errors.NOT_FOUND())
				}

				const rows = yield* tx.query(
					tx.client
						.select({
							seq: foldSessionEvents.seq,
							eventId: foldSessionEvents.event_id,
							ts: foldSessionEvents.ts,
							event: foldSessionEvents.event,
						})
						.from(foldSessionEvents)
						.where(eq(foldSessionEvents.session_id, input.sessionId))
						.orderBy(asc(foldSessionEvents.seq)),
				)

				return rows.map((row) => FoldSessionEventEntrySchema.parse(row).event)
			}),
		)
		.pipe(
			Effect.tap((events) =>
				Effect.logInfo('Fold session events listed').pipe(
					Effect.annotateLogs({ sessionId: input.sessionId, count: events.length }),
				),
			),
			Effect.tapError((error) => Effect.logError(error)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return { entries }
})
