import { NO_STAGE_KEY } from '@openlayer/openlayer-api-contract/api/metrics/stageSpendTrend'
import { sql } from 'drizzle-orm'
import { Context, Data, Effect, Layer, Schema } from 'effect'

import type { PostgresDbQueryError } from '../postgres/postgres-db.errors'
import { PostgresDb } from '../postgres/postgres-db.service'
import { mostProgressedStageSql } from './stage-attribution'

/** Epoch ms already shifted into the caller's calendar by `resolveMetricsRange`, so this service does no timezone arithmetic. */
export interface OrganizationSpendWindow {
	readonly startTimestamp: bigint
	readonly endTimestamp: bigint
}

export interface SpendByPersonAndStage {
	readonly userId: string
	readonly stage: string
	readonly costUsd: number
}

export interface SpendByPersonAndMode {
	readonly userId: string
	readonly mode: string
	readonly costUsd: number
}

export class PersonSpendAnalyticsUnavailable extends Data.TaggedError('PersonSpendAnalyticsUnavailable')<{
	readonly retryable: boolean
}> {}

export class PersonSpendAnalyticsRowInvalid extends Data.TaggedError('PersonSpendAnalyticsRowInvalid')<{
	readonly operation: string
}> {}

export type PersonSpendAnalyticsError = PersonSpendAnalyticsUnavailable | PersonSpendAnalyticsRowInvalid

// Decoded rather than coerced so a column-type change fails loudly instead of yielding NaN dollars.
// A NULL sum means every row in the group had no cost, so it folds to 0.
const SummedCostUsd = Schema.NullOr(Schema.Number)

const SpendByPersonAndStageRow = Schema.Struct({
	user_id: Schema.String,
	stage: Schema.String,
	cost_usd: SummedCostUsd,
})

const SpendByPersonAndModeRow = Schema.Struct({
	user_id: Schema.String,
	mode: Schema.String,
	cost_usd: SummedCostUsd,
})

const captureThenReportUnavailable = (operation: string) => (error: PostgresDbQueryError) =>
	Effect.logError('Person spend analytics query failed', error).pipe(
		Effect.annotateLogs({ operation }),
		Effect.andThen(Effect.fail(new PersonSpendAnalyticsUnavailable({ retryable: error.retryable }))),
	)

const decodeSpendRows = <S extends Schema.Top>(schema: S, operation: string, rows: unknown) =>
	Schema.decodeUnknownEffect(Schema.Array(schema))(rows).pipe(
		Effect.tapError((issue) =>
			Effect.logError('Person spend analytics row decode failed', issue).pipe(Effect.annotateLogs({ operation })),
		),
		Effect.mapError(() => new PersonSpendAnalyticsRowInvalid({ operation })),
	)

const summarizeSpendByPersonAndStage = Effect.fn('metrics.summarize_spend_by_person_and_stage')(function* (
	input: OrganizationSpendWindow,
) {
	const postgres = yield* PostgresDb

	const rows = yield* postgres
		.query(
			postgres.client.execute(sql`
				WITH usage_rows AS (
					SELECT session_id, session_creator_user_id, cost_usd
					FROM session_usage_events
					WHERE occurred_at >= ${input.startTimestamp}
						AND occurred_at <= ${input.endTimestamp}
				),
				session_stage AS (
					SELECT s.id, ${mostProgressedStageSql()} AS stage
					FROM sessions s
					WHERE s.id IN (SELECT DISTINCT session_id FROM usage_rows)
				)
				SELECT
					u.session_creator_user_id AS user_id,
					COALESCE(ss.stage, ${NO_STAGE_KEY}) AS stage,
					SUM(u.cost_usd) AS cost_usd
				FROM usage_rows u
				JOIN session_stage ss ON ss.id = u.session_id
				GROUP BY 1, 2
			`),
		)
		.pipe(
			Effect.catchTag(
				'PostgresDbQueryError',
				captureThenReportUnavailable('metrics.summarize_spend_by_person_and_stage'),
			),
		)

	const decoded = yield* decodeSpendRows(
		SpendByPersonAndStageRow,
		'metrics.summarize_spend_by_person_and_stage',
		rows,
	)

	return decoded.map(
		(row): SpendByPersonAndStage => ({
			userId: row.user_id,
			stage: row.stage,
			costUsd: row.cost_usd ?? 0,
		}),
	)
})

// Joins through `sessions`, not the denormalized `session_usage_events.task_id`, so a reassigned session
// reports its current task's mode, matching `modeSpendTrend`.
const summarizeSpendByPersonAndMode = Effect.fn('metrics.summarize_spend_by_person_and_mode')(function* (
	input: OrganizationSpendWindow,
) {
	const postgres = yield* PostgresDb

	const rows = yield* postgres
		.query(
			postgres.client.execute(sql`
				SELECT
					sue.session_creator_user_id AS user_id,
					COALESCE(t.workflow_type, 'freeform') AS mode,
					SUM(sue.cost_usd) AS cost_usd
				FROM session_usage_events sue
				JOIN sessions s ON s.id = sue.session_id
				LEFT JOIN tasks t ON t.id = s.task_id
				WHERE sue.occurred_at >= ${input.startTimestamp}
					AND sue.occurred_at <= ${input.endTimestamp}
				GROUP BY 1, 2
			`),
		)
		.pipe(
			Effect.catchTag(
				'PostgresDbQueryError',
				captureThenReportUnavailable('metrics.summarize_spend_by_person_and_mode'),
			),
		)

	const decoded = yield* decodeSpendRows(SpendByPersonAndModeRow, 'metrics.summarize_spend_by_person_and_mode', rows)

	return decoded.map(
		(row): SpendByPersonAndMode => ({
			userId: row.user_id,
			mode: row.mode,
			costUsd: row.cost_usd ?? 0,
		}),
	)
})

export class PersonSpendAnalytics extends Context.Service<
	PersonSpendAnalytics,
	{
		readonly spendByPersonAndStage: (
			input: OrganizationSpendWindow,
		) => Effect.Effect<ReadonlyArray<SpendByPersonAndStage>, PersonSpendAnalyticsError, PostgresDb>
		readonly spendByPersonAndMode: (
			input: OrganizationSpendWindow,
		) => Effect.Effect<ReadonlyArray<SpendByPersonAndMode>, PersonSpendAnalyticsError, PostgresDb>
	}
>()('PersonSpendAnalytics') {}

export const PersonSpendAnalyticsLive = Layer.succeed(PersonSpendAnalytics, {
	spendByPersonAndStage: summarizeSpendByPersonAndStage,
	spendByPersonAndMode: summarizeSpendByPersonAndMode,
})
