import { enumerateBuckets } from '@openlayer/openlayer-api-contract/api/metrics/range'
import { sql } from 'drizzle-orm'

import { apiBaseForAdvancedMetrics } from '../../base'
import { bucketKey, bucketKeySql, excludeKnownHumanCommits, resolveHistoryWindow } from './utils'

export const rangeOverviewProcedure = apiBaseForAdvancedMetrics.metrics.rangeOverview.handler(
	async ({ context, input }) => {
		const { db } = context.services
		const offsetMinutes = input.timezoneOffset ?? 0

		const { earliestDate, latestDate, startTimestamp, endTimestamp } = resolveHistoryWindow(offsetMinutes)

		const spendQuery = db.execute<{
			bucket_start: string | Date
			cost_usd: number | null
		}>(sql`
			SELECT
				${bucketKeySql(sql`occurred_at`, 'day', offsetMinutes)} AS bucket_start,
				SUM(cost_usd) AS cost_usd
			FROM session_usage_events
			WHERE occurred_at >= ${startTimestamp}
				AND occurred_at <= ${endTimestamp}
			GROUP BY bucket_start
		`)

		const attributionStartQuery = db.execute<{ started_on: string | Date | null }>(sql`
			SELECT ${bucketKeySql(sql`MIN(committed_at)`, 'day', offsetMinutes)} AS started_on
			FROM authored_commits
			WHERE TRUE
				${excludeKnownHumanCommits()}
		`)

		const [spendRows, attributionRows] = await Promise.all([spendQuery, attributionStartQuery])

		const spendByDay = new Map<string, number>()
		for (const row of spendRows as Array<Record<string, unknown>>) {
			const cost = row.cost_usd === null || row.cost_usd === undefined ? 0 : Number(row.cost_usd)
			spendByDay.set(bucketKey(row.bucket_start as string | Date), cost)
		}

		const startedOn = (attributionRows as Array<Record<string, unknown>>)[0]?.started_on
		const attributionStartDate =
			startedOn === null || startedOn === undefined ? null : bucketKey(startedOn as string | Date)

		const days = enumerateBuckets(earliestDate, latestDate, 'day').map((date) => ({
			date,
			costUsd: spendByDay.get(date) ?? 0,
		}))

		return { days, earliestDate, latestDate, attributionStartDate }
	},
)
