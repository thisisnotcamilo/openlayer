import { sql } from 'drizzle-orm'

import { apiBaseForAdvancedMetrics } from '../../base'
import { bucketKey, bucketKeySql, resolveMetricsRange } from './utils'

export const modelSpendTrendProcedure = apiBaseForAdvancedMetrics.metrics.modelSpendTrend.handler(
	async ({ context, input }) => {
		const { db } = context.services

		const { startTimestamp, endTimestamp, bucket, offsetMinutes, startDate, endDate } = resolveMetricsRange(input)

		const rows = await db.execute<{
			bucket_start: string | Date
			model: string
			cost_usd: number | null
		}>(sql`
			SELECT
				${bucketKeySql(sql`occurred_at`, bucket, offsetMinutes)} AS bucket_start,
				model,
				SUM(cost_usd) AS cost_usd
			FROM session_usage_events
			WHERE occurred_at >= ${startTimestamp}
				AND occurred_at <= ${endTimestamp}
			GROUP BY 1, 2
		`)

		const data = (rows as Array<Record<string, unknown>>).map((row) => ({
			bucketStart: bucketKey(row.bucket_start as string | Date),
			model: String(row.model),
			costUsd: row.cost_usd === null || row.cost_usd === undefined ? 0 : Number(row.cost_usd),
		}))

		return { data, startDate, endDate }
	},
)
