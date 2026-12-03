import { PULL_REQUEST_COUNTED_TIERS } from '@openlayer/git-attribution'
import { CodingAgentZodSchema } from '@openlayer/schemas/coding-agent'
import { sql } from 'drizzle-orm'

import { apiBaseForAdvancedMetrics } from '../../base'
import { excludeKnownHumanCommits, resolveHistoryWindow } from './utils'

export const scatterFilterOptionsProcedure = apiBaseForAdvancedMetrics.metrics.scatterFilterOptions.handler(
	async ({ context, input }) => {
		const { db } = context.services
		const offsetMinutes = input.timezoneOffset ?? 0

		const { startTimestamp, endTimestamp } = resolveHistoryWindow(offsetMinutes)

		const modelsQuery = db.execute<{ model: string }>(sql`
			SELECT DISTINCT model
			FROM session_usage_events
			WHERE occurred_at >= ${startTimestamp}
				AND occurred_at <= ${endTimestamp}
			ORDER BY model
		`)

		const agentsQuery = db.execute<{ agent: string }>(sql`
			SELECT DISTINCT agent FROM (
				SELECT coding_agent AS agent
				FROM session_usage_events
				WHERE occurred_at >= ${startTimestamp}
					AND occurred_at <= ${endTimestamp}
				UNION
				SELECT coding_agent
				FROM authored_commits
				WHERE committed_at >= ${startTimestamp}
					AND committed_at <= ${endTimestamp}
					${excludeKnownHumanCommits()}
			) agents_union
			WHERE agent IS NOT NULL
			ORDER BY agent
		`)

		const reposQuery = db.execute<{ repo: string }>(sql`
			SELECT DISTINCT repo FROM (
				SELECT repo_full_name AS repo
				FROM authored_commits
				WHERE committed_at >= ${startTimestamp}
					AND committed_at <= ${endTimestamp}
					${excludeKnownHumanCommits()}
				UNION
				SELECT repo_full_name
				FROM pull_requests
				WHERE state = 'merged'
					AND attribution_method IN ${[...PULL_REQUEST_COUNTED_TIERS]}
					AND merged_at >= ${startTimestamp}
					AND merged_at <= ${endTimestamp}
			) repos_union
			WHERE repo IS NOT NULL
			ORDER BY repo
		`)

		const [modelRows, agentRows, repoRows] = await Promise.all([modelsQuery, agentsQuery, reposQuery])

		return {
			models: (modelRows as Array<Record<string, unknown>>).map((row) => String(row.model)),
			agents: CodingAgentZodSchema.array().parse(
				(agentRows as Array<Record<string, unknown>>).map((row) => String(row.agent)),
			),
			repos: (repoRows as Array<Record<string, unknown>>).map((row) => String(row.repo)),
		}
	},
)
