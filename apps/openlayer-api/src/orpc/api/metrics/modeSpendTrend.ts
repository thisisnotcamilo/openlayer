import { sql } from 'drizzle-orm'

import { apiBaseForAdvancedMetrics } from '../../base'
import { bucketKey, bucketKeySql, resolveMetricsRange } from './utils'

// Joins through `sessions`, not the denormalized `session_usage_events.task_id`, so a reassigned
// session reports its current task's mode.
export const modeSpendTrendProcedure = apiBaseForAdvancedMetrics.metrics.modeSpendTrend.handler(
	async ({ context, input }) => {
		const { db } = context.services

		const { startTimestamp, endTimestamp, bucket, offsetMinutes, startDate, endDate } = resolveMetricsRange(input)

		const rows = await db.execute<{
			bucket_start: string | Date
			mode: string
			cost_usd: number | null
		}>(sql`
			SELECT
				${bucketKeySql(sql`sue.occurred_at`, bucket, offsetMinutes)} AS bucket_start,
				COALESCE(t.workflow_type, 'freeform') AS mode,
				SUM(sue.cost_usd) AS cost_usd
			FROM session_usage_events sue
			JOIN sessions s ON s.id = sue.session_id
			LEFT JOIN tasks t ON t.id = s.task_id
			WHERE sue.occurred_at >= ${startTimestamp}
				AND sue.occurred_at <= ${endTimestamp}
			GROUP BY 1, 2
		`)

		const data = (rows as Array<Record<string, unknown>>).map((row) => ({
			bucketStart: bucketKey(row.bucket_start as string | Date),
			mode: String(row.mode),
			costUsd: row.cost_usd === null || row.cost_usd === undefined ? 0 : Number(row.cost_usd),
		}))

		return { data, startDate, endDate }
	},
)
