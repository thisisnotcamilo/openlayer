import { NO_STAGE_KEY } from '@openlayer/openlayer-api-contract/api/metrics/stageSpendTrend'
import { sql } from 'drizzle-orm'

import { mostProgressedStageSql } from '../../../effects/services/metrics/stage-attribution'
import { apiBaseForAdvancedMetrics } from '../../base'
import { bucketKey, bucketKeySql, resolveMetricsRange } from './utils'

export const stageSpendTrendProcedure = apiBaseForAdvancedMetrics.metrics.stageSpendTrend.handler(
	async ({ context, input }) => {
		const { db } = context.services

		const { startTimestamp, endTimestamp, bucket, offsetMinutes, startDate, endDate } = resolveMetricsRange(input)

		const rows = await db.execute<{
			bucket_start: string | Date
			stage: string
			cost_usd: number | null
		}>(sql`
			WITH usage_rows AS (
				SELECT
					session_id,
					${bucketKeySql(sql`occurred_at`, bucket, offsetMinutes)} AS bucket_start,
					cost_usd
				FROM session_usage_events
				WHERE occurred_at >= ${startTimestamp}
					AND occurred_at <= ${endTimestamp}
			),
			session_stage AS (
				SELECT s.id, ${mostProgressedStageSql()} AS stage
				FROM sessions s
				WHERE s.id IN (SELECT DISTINCT session_id FROM usage_rows)
			)
			SELECT
				u.bucket_start,
				COALESCE(ss.stage, ${NO_STAGE_KEY}) AS stage,
				SUM(u.cost_usd) AS cost_usd
			FROM usage_rows u
			JOIN session_stage ss ON ss.id = u.session_id
			GROUP BY 1, 2
		`)

		const data = (rows as Array<Record<string, unknown>>).map((row) => ({
			bucketStart: bucketKey(row.bucket_start as string | Date),
			stage: String(row.stage),
			costUsd: row.cost_usd === null || row.cost_usd === undefined ? 0 : Number(row.cost_usd),
		}))

		return { data, startDate, endDate }
	},
)
