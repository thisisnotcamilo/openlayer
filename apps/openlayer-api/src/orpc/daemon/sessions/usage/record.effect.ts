import { sessionUsageEvents } from '@openlayer/db/tables/session-usage-events'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase, tapUnexpectedFailure } from '../../../effect-base'
import { lockSessionDaemonRunsEffect } from '../../lock-session-daemon-runs'

const hoist = (tokens: Record<string, number>) => ({
	input_tokens: tokens.input_tokens ?? 0,
	output_tokens: tokens.output_tokens ?? 0,
	cache_read_tokens: tokens.cache_read_input_tokens ?? 0,
	cache_creation_tokens: tokens.cache_creation_input_tokens ?? 0,
})

// Deliberately does not touch last_activity_at/num_events: usage reports are not conversation activity.
export const recordSessionUsageEffectProcedure = effectOrpcDaemonBase.sessions.usage.record.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId, hostId } = context.auth

	const recorded = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const session = yield* lockSessionDaemonRunsEffect(tx, input.sessionId, { userId, hostId }, [
					'task_id',
					'created_by',
					'resource_owner_user_id',
					'coding_agent',
				])
				if (!session) {
					return yield* Effect.fail(errors.NOT_FOUND())
				}

				const inserted = yield* tx.query(
					tx.client
						.insert(sessionUsageEvents)
						.values(
							input.entries.map((entry) => ({
								session_id: input.sessionId,
								resource_owner_user_id: session.resource_owner_user_id,
								session_creator_user_id: session.created_by,
								task_id: session.task_id,
								coding_agent: session.coding_agent,
								source: input.source,
								report_key: input.reportKey,
								model: entry.model,
								tokens: entry.tokens,
								...hoist(entry.tokens),
								cost_usd: entry.costUsd,
								occurred_at: BigInt(input.occurredAt),
							})),
						)
						.onConflictDoNothing()
						.returning({ id: sessionUsageEvents.id }),
				)

				return inserted.length
			}),
		)
		.pipe(
			Effect.tap((count) =>
				Effect.logInfo('Session usage recorded').pipe(
					Effect.annotateLogs({ sessionId: input.sessionId, userId, recorded: count }),
				),
			),
			tapUnexpectedFailure,
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return { recorded }
})
