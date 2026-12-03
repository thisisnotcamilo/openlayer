import { TASK_FAN_OUT_MODEL_CAP } from '@openlayer/openlayer-api-contract/api/metrics/taskFanOut'
import { sql } from 'drizzle-orm'

import { apiBaseForAdvancedMetrics } from '../../base'
import { resolveMetricsRange } from './utils'

type FanOutRow = {
	dimension: 'contributors' | 'agents' | 'models'
	count: number | string
	folded: boolean
	task_count: number | string
	tokens: number | string
	cost_usd: number | string | null
}

const num = (value: number | string | null | undefined): number =>
	value === null || value === undefined ? 0 : Number(value)

// Privacy: the contributor dimension counts distinct session creators and never selects a user id,
// so this endpoint cannot yield a per-person total.
export const taskFanOutProcedure = apiBaseForAdvancedMetrics.metrics.taskFanOut.handler(async ({ context, input }) => {
	const { db } = context.services

	const { startTimestamp, endTimestamp, startDate, endDate } = resolveMetricsRange(input)

	const rows = await db.execute<FanOutRow>(sql`
			WITH usage_rows AS (
				SELECT
					u.task_id,
					u.session_creator_user_id,
					u.coding_agent,
					u.model,
					u.cost_usd,
					u.input_tokens + u.output_tokens + u.cache_read_tokens + u.cache_creation_tokens
						AS total_tokens
				FROM session_usage_events u
				WHERE u.occurred_at >= ${startTimestamp}
					AND u.occurred_at <= ${endTimestamp}
					AND u.task_id IS NOT NULL
			),
			per_task AS (
				SELECT
					ur.task_id,
					COALESCE(SUM(ur.total_tokens), 0)::bigint AS tokens,
					COALESCE(SUM(ur.cost_usd), 0) AS cost_usd,
					COUNT(DISTINCT ur.coding_agent)::int AS agent_count,
					COUNT(DISTINCT ur.model)::int AS model_count,
					(
						SELECT COUNT(DISTINCT person)::int
						FROM UNNEST(
							ARRAY_AGG(DISTINCT ur.session_creator_user_id) || ARRAY[MAX(t.created_by)]
						) AS person
					) AS contributor_count
				FROM usage_rows ur
				JOIN tasks t ON t.id = ur.task_id
				GROUP BY ur.task_id
			),
			-- One row per (dimension, bucket). LEAST() does the model fold, and
			-- carries the flag that tells the client to label it "or more".
			bucketed AS (
				SELECT 'contributors' AS dimension, contributor_count AS count, FALSE AS folded,
					tokens, cost_usd FROM per_task
				UNION ALL
				SELECT 'agents', agent_count, FALSE, tokens, cost_usd FROM per_task
				UNION ALL
				SELECT 'models', LEAST(model_count, ${TASK_FAN_OUT_MODEL_CAP}),
					model_count > ${TASK_FAN_OUT_MODEL_CAP}, tokens, cost_usd FROM per_task
			)
			SELECT
				dimension,
				count,
				BOOL_OR(folded) AS folded,
				COUNT(*)::int AS task_count,
				COALESCE(SUM(tokens), 0)::bigint AS tokens,
				COALESCE(SUM(cost_usd), 0) AS cost_usd
			FROM bucketed
			GROUP BY dimension, count
			ORDER BY dimension, count
		`)

	const fanOutRows = rows
	const bucketsFor = (dimension: FanOutRow['dimension']) =>
		fanOutRows
			.filter((row) => row.dimension === dimension)
			.map((row) => ({
				count: num(row.count),
				folded: row.folded === true,
				taskCount: num(row.task_count),
				tokens: num(row.tokens),
				costUsd: num(row.cost_usd),
			}))

	// Contributors never folds, so its buckets total the range.
	const contributors = bucketsFor('contributors')

	return {
		contributors,
		agents: bucketsFor('agents'),
		models: bucketsFor('models'),
		taskCount: contributors.reduce((sum, bucket) => sum + bucket.taskCount, 0),
		tokens: contributors.reduce((sum, bucket) => sum + bucket.tokens, 0),
		startDate,
		endDate,
	}
})
