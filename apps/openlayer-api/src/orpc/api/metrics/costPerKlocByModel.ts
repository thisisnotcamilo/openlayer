import { sql } from 'drizzle-orm'
import * as Schema from 'effect/Schema'

import { apiBaseForAdvancedMetrics } from '../../base'
import { bucketKey, bucketKeySql, excludeKnownHumanCommits, RATIO_LEAD_IN, resolveMetricsRange } from './utils'

const SqlNumber = Schema.Union([Schema.Number, Schema.NumberFromString])
const NullableSqlNumber = Schema.NullOr(SqlNumber)

const CostPerKlocCellRow = Schema.Struct({
	bucket_start: Schema.Union([Schema.String, Schema.Date]),
	model: Schema.String,
	cost_usd: NullableSqlNumber,
	additions: NullableSqlNumber,
	deletions: NullableSqlNumber,
	commit_count: NullableSqlNumber,
})

const CostPerKlocCoverageRow = Schema.Struct({
	bucket_start: Schema.Union([Schema.String, Schema.Date]),
	attributed: NullableSqlNumber,
	total: NullableSqlNumber,
})

const parseCostPerKlocCellRows = Schema.decodeUnknownSync(Schema.Array(CostPerKlocCellRow))
const parseCostPerKlocCoverageRows = Schema.decodeUnknownSync(Schema.Array(CostPerKlocCoverageRow))

// A session's model is its highest-cost model over its whole usage history, not just the range, so a
// commit near a range edge keeps its model as the brush moves. Spend and LOC both join through
// `session_model` so the two sides of the ratio sum over the same sessions.
export const costPerKlocByModelProcedure = apiBaseForAdvancedMetrics.metrics.costPerKlocByModel.handler(
	async ({ context, input }) => {
		const { db } = context.services

		const range = resolveMetricsRange(input, RATIO_LEAD_IN)
		const { startTimestamp, endTimestamp, bucket, offsetMinutes } = range

		const cellsQuery = db.execute(sql`
			WITH relevant_sessions AS (
				SELECT DISTINCT session_id
				FROM session_usage_events
				WHERE occurred_at >= ${startTimestamp}
					AND occurred_at <= ${endTimestamp}
				UNION
				SELECT DISTINCT session_id
				FROM authored_commits
				WHERE committed_at >= ${startTimestamp}
					AND committed_at <= ${endTimestamp}
					AND session_id IS NOT NULL
			),
			model_cost AS (
				SELECT sue.session_id, sue.model, SUM(sue.cost_usd) AS cost
				FROM session_usage_events sue
				JOIN relevant_sessions rs ON rs.session_id = sue.session_id
				GROUP BY 1, 2
			),
			dominant AS (
				-- Highest summed cost wins; NULLS LAST so a priced model always
				-- beats an unpriced one, and the model name breaks ties so the
				-- assignment is deterministic across refetches.
				SELECT DISTINCT ON (session_id) session_id, model
				FROM model_cost
				ORDER BY session_id, cost DESC NULLS LAST, model
			),
			session_model AS (
				SELECT rs.session_id, COALESCE(d.model, s.resolved_model, s.model) AS model
				FROM relevant_sessions rs
				LEFT JOIN dominant d ON d.session_id = rs.session_id
				LEFT JOIN sessions s ON s.id = rs.session_id
			),
			spend AS (
				SELECT
					${bucketKeySql(sql`sue.occurred_at`, bucket, offsetMinutes)} AS bucket_start,
					sm.model AS model,
					SUM(sue.cost_usd) AS cost_usd
				FROM session_usage_events sue
				JOIN session_model sm ON sm.session_id = sue.session_id
				WHERE sue.occurred_at >= ${startTimestamp}
					AND sue.occurred_at <= ${endTimestamp}
					AND sm.model IS NOT NULL
				GROUP BY 1, 2
			),
			loc AS (
				SELECT
					${bucketKeySql(sql`c.committed_at`, bucket, offsetMinutes)} AS bucket_start,
					sm.model AS model,
					SUM(c.additions)::text AS additions,
					SUM(c.deletions)::text AS deletions,
					COUNT(*)::text AS commit_count
				FROM authored_commits c
				JOIN session_model sm ON sm.session_id = c.session_id
				WHERE c.committed_at >= ${startTimestamp}
					AND c.committed_at <= ${endTimestamp}
					AND sm.model IS NOT NULL
				GROUP BY 1, 2
			)
			SELECT
				COALESCE(spend.bucket_start, loc.bucket_start) AS bucket_start,
				COALESCE(spend.model, loc.model) AS model,
				spend.cost_usd AS cost_usd,
				loc.additions AS additions,
				loc.deletions AS deletions,
				loc.commit_count AS commit_count
			FROM spend
			FULL OUTER JOIN loc ON spend.bucket_start = loc.bucket_start AND spend.model = loc.model
		`)

		const coverageQuery = db.execute(sql`
			SELECT
				${bucketKeySql(sql`committed_at`, bucket, offsetMinutes)} AS bucket_start,
				SUM(additions + deletions) FILTER (WHERE session_id IS NOT NULL)::text AS attributed,
				SUM(additions + deletions)::text AS total
			FROM authored_commits
			WHERE committed_at >= ${startTimestamp}
				AND committed_at <= ${endTimestamp}
				${excludeKnownHumanCommits()}
			GROUP BY bucket_start
		`)

		const [rawCellRows, rawCoverageRows] = await Promise.all([cellsQuery, coverageQuery])
		const cellRows = parseCostPerKlocCellRows(rawCellRows)
		const coverageRows = parseCostPerKlocCoverageRows(rawCoverageRows)

		const data = cellRows.map((row) => {
			const costUsd = row.cost_usd ?? 0
			const locChanged = (row.additions ?? 0) + (row.deletions ?? 0)
			const key = bucketKey(row.bucket_start)
			return {
				bucketStart: key,
				inRange: key >= range.startDate,
				model: row.model,
				costUsd,
				locChanged,
				commitCount: row.commit_count ?? 0,
				costPerKloc: locChanged > 0 ? costUsd / (locChanged / 1000) : null,
			}
		})

		const coverageByBucket = new Map<string, { attributed: number; total: number }>()
		for (const row of coverageRows) {
			coverageByBucket.set(bucketKey(row.bucket_start), {
				attributed: row.attributed ?? 0,
				total: row.total ?? 0,
			})
		}

		const coverage = range.inRangeBucketKeys.map((key) => {
			const { attributed, total } = coverageByBucket.get(key) ?? { attributed: 0, total: 0 }
			return {
				bucketStart: key,
				attributedLocChanged: attributed,
				totalLocChanged: total,
				coverage: total > 0 ? attributed / total : null,
			}
		})

		return { data, coverage, startDate: range.startDate, endDate: range.endDate }
	},
)
