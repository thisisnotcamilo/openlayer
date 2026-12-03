import { PULL_REQUEST_COUNTED_TIERS } from '@openlayer/git-attribution'
import { sql } from 'drizzle-orm'
import pLimit from 'p-limit'

import { apiBaseForAdvancedMetrics } from '../../base'
import { excludeKnownHumanCommits, resolveMetricsRange } from './utils'

// Bounds one request's share of the shared database pool (DB_POOL_MAX defaults to 10).
const SCATTER_QUERY_CONCURRENCY = 3

export const usersScatterProcedure = apiBaseForAdvancedMetrics.metrics.usersScatter.handler(
	async ({ context, input }) => {
		const { db } = context.services

		const { startTimestamp, endTimestamp, startDate, endDate } = resolveMetricsRange(input)

		const models = input.models && input.models.length > 0 ? input.models : undefined
		const agents = input.agents && input.agents.length > 0 ? input.agents : undefined
		const repos = input.repos && input.repos.length > 0 ? input.repos : undefined

		const limit = pLimit(SCATTER_QUERY_CONCURRENCY)
		const runBounded = <T>(query: () => PromiseLike<T>) => limit(query)

		const usageQuery = () =>
			db.execute<{
				user_id: string
				cost_usd: number | null
				input_tokens: string
				output_tokens: string
			}>(sql`
				SELECT
					session_creator_user_id AS user_id,
					SUM(cost_usd) AS cost_usd,
					SUM(input_tokens)::text AS input_tokens,
					SUM(output_tokens)::text AS output_tokens
				FROM session_usage_events
				WHERE occurred_at >= ${startTimestamp}
					AND occurred_at <= ${endTimestamp}
					${models ? sql`AND model IN ${models}` : sql``}
					${agents ? sql`AND coding_agent IN ${agents}` : sql``}
				GROUP BY 1
			`)

		// Commits and PRs are credited to the task owner at capture but usage to the session creator, so both
		// are re-keyed through the session to put every axis of one dot on the same person.
		const commitQuery = () =>
			db.execute<{
				user_id: string
				additions: string
				deletions: string
				commit_count: string
			}>(sql`
				SELECT
					COALESCE(s.created_by, c.resource_owner_user_id) AS user_id,
					SUM(c.additions)::text AS additions,
					SUM(c.deletions)::text AS deletions,
					COUNT(*)::text AS commit_count
				FROM authored_commits c
				LEFT JOIN sessions s ON s.id = c.session_id
				WHERE c.committed_at >= ${startTimestamp}
					AND c.committed_at <= ${endTimestamp}
					${excludeKnownHumanCommits(sql`c.attribution_method`)}
					${agents ? sql`AND c.coding_agent IN ${agents}` : sql``}
					${repos ? sql`AND c.repo_full_name IN ${repos}` : sql``}
				GROUP BY 1
			`)

		const prQuery = () =>
			db.execute<{
				user_id: string
				pr_count: string
			}>(sql`
				SELECT
					COALESCE(s.created_by, pr.resource_owner_user_id) AS user_id,
					COUNT(*)::text AS pr_count
				FROM pull_requests pr
				LEFT JOIN sessions s ON s.id = pr.session_id
				WHERE pr.state = 'merged'
					AND pr.author_is_bot = false
					AND pr.resource_owner_user_id IS NOT NULL
					AND pr.attribution_method IN ${[...PULL_REQUEST_COUNTED_TIERS]}
					AND pr.merged_at >= ${startTimestamp}
					AND pr.merged_at <= ${endTimestamp}
					${repos ? sql`AND pr.repo_full_name IN ${repos}` : sql``}
				GROUP BY 1
			`)

		const [usageRows, commitRows, prRows] = await Promise.all([
			runBounded(usageQuery),
			runBounded(commitQuery),
			runBounded(prQuery),
		])

		const byUser = new Map<
			string,
			{
				userId: string
				costUsd: number
				inputTokens: number
				outputTokens: number
				locAdded: number
				locDeleted: number
				commitCount: number
				prsMerged: number
			}
		>()

		const getOrCreate = (userId: string) => {
			let row = byUser.get(userId)
			if (!row) {
				row = {
					userId,
					costUsd: 0,
					inputTokens: 0,
					outputTokens: 0,
					locAdded: 0,
					locDeleted: 0,
					commitCount: 0,
					prsMerged: 0,
				}
				byUser.set(userId, row)
			}
			return row
		}

		for (const row of usageRows as Array<Record<string, unknown>>) {
			const entry = getOrCreate(String(row.user_id))
			entry.costUsd = row.cost_usd === null || row.cost_usd === undefined ? 0 : Number(row.cost_usd)
			entry.inputTokens = Number.parseInt(String(row.input_tokens), 10)
			entry.outputTokens = Number.parseInt(String(row.output_tokens), 10)
		}

		for (const row of commitRows as Array<Record<string, unknown>>) {
			const entry = getOrCreate(String(row.user_id))
			entry.locAdded = Number.parseInt(String(row.additions), 10)
			entry.locDeleted = Number.parseInt(String(row.deletions), 10)
			entry.commitCount = Number.parseInt(String(row.commit_count), 10)
		}

		for (const row of prRows as Array<Record<string, unknown>>) {
			const entry = getOrCreate(String(row.user_id))
			entry.prsMerged = Number.parseInt(String(row.pr_count), 10)
		}

		return {
			data: Array.from(byUser.values()),
			startDate,
			endDate,
		}
	},
)
