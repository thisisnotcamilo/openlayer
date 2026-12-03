import { PULL_REQUEST_COUNTED_TIERS } from '@openlayer/git-attribution'
import { sql } from 'drizzle-orm'

import { apiBaseForAdvancedMetrics } from '../../base'
import { bucketKey, bucketKeySql, excludeKnownHumanCommits, RATIO_LEAD_IN, resolveMetricsRange } from './utils'

export const unitCostTrendProcedure = apiBaseForAdvancedMetrics.metrics.unitCostTrend.handler(
	async ({ context, input }) => {
		const { db } = context.services

		const range = resolveMetricsRange(input, RATIO_LEAD_IN)
		const { startTimestamp, endTimestamp, bucket, offsetMinutes } = range

		const spendQuery = db.execute<{
			bucket_start: string | Date
			cost_usd: number | null
		}>(sql`
			SELECT
				${bucketKeySql(sql`occurred_at`, bucket, offsetMinutes)} AS bucket_start,
				SUM(cost_usd) AS cost_usd
			FROM session_usage_events
			WHERE occurred_at >= ${startTimestamp}
				AND occurred_at <= ${endTimestamp}
			GROUP BY bucket_start
		`)

		const locQuery = db.execute<{
			bucket_start: string | Date
			additions: string
			deletions: string
			commit_count: string
		}>(sql`
			SELECT
				${bucketKeySql(sql`committed_at`, bucket, offsetMinutes)} AS bucket_start,
				SUM(additions)::text AS additions,
				SUM(deletions)::text AS deletions,
				COUNT(*)::text AS commit_count
			FROM authored_commits
			WHERE committed_at >= ${startTimestamp}
				AND committed_at <= ${endTimestamp}
				${excludeKnownHumanCommits()}
			GROUP BY bucket_start
		`)

		const prQuery = db.execute<{
			bucket_start: string | Date
			pr_count: string
		}>(sql`
			SELECT
				${bucketKeySql(sql`merged_at`, bucket, offsetMinutes)} AS bucket_start,
				COUNT(*)::text AS pr_count
			FROM pull_requests
			WHERE state = 'merged'
				AND author_is_bot = false
				AND resource_owner_user_id IS NOT NULL
				AND attribution_method IN ${[...PULL_REQUEST_COUNTED_TIERS]}
				AND merged_at >= ${startTimestamp}
				AND merged_at <= ${endTimestamp}
			GROUP BY bucket_start
		`)

		const [spendRows, locRows, prRows] = await Promise.all([spendQuery, locQuery, prQuery])

		const spendByBucket = new Map<string, number>()
		for (const row of spendRows as Array<Record<string, unknown>>) {
			const cost = row.cost_usd === null || row.cost_usd === undefined ? 0 : Number(row.cost_usd)
			spendByBucket.set(bucketKey(row.bucket_start as string | Date), cost)
		}

		const locByBucket = new Map<string, { locChanged: number; commitCount: number }>()
		for (const row of locRows as Array<Record<string, unknown>>) {
			locByBucket.set(bucketKey(row.bucket_start as string | Date), {
				locChanged: Number.parseInt(String(row.additions), 10) + Number.parseInt(String(row.deletions), 10),
				commitCount: Number.parseInt(String(row.commit_count), 10),
			})
		}

		const prsByBucket = new Map<string, number>()
		for (const row of prRows as Array<Record<string, unknown>>) {
			prsByBucket.set(bucketKey(row.bucket_start as string | Date), Number.parseInt(String(row.pr_count), 10))
		}

		const data = range.bucketKeys.map((key) => {
			const { locChanged, commitCount } = locByBucket.get(key) ?? { locChanged: 0, commitCount: 0 }
			return {
				bucketStart: key,
				inRange: key >= range.startDate,
				costUsd: spendByBucket.get(key) ?? 0,
				locChanged,
				commitCount,
				prsMerged: prsByBucket.get(key) ?? 0,
			}
		})

		return { data, startDate: range.startDate, endDate: range.endDate }
	},
)
