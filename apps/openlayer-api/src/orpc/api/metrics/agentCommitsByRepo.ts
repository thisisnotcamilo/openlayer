import { sql } from 'drizzle-orm'

import { apiBaseForAdvancedMetrics } from '../../base'
import { resolveMetricsRange } from './utils'

export const agentCommitsByRepoProcedure = apiBaseForAdvancedMetrics.metrics.agentCommitsByRepo.handler(
	async ({ context, input }) => {
		const { db } = context.services

		const { startTimestamp, endTimestamp, startDate, endDate } = resolveMetricsRange(input)

		const rows = await db.execute<{
			repo_full_name: string
			attribution_method: string
			commit_count: string
		}>(sql`
			SELECT
				repo_full_name,
				attribution_method,
				COUNT(*)::text AS commit_count
			FROM authored_commits
			WHERE committed_at >= ${startTimestamp}
				AND committed_at <= ${endTimestamp}
				AND repo_full_name IS NOT NULL
				AND attribution_method IN ('confirmed', 'inferred')
			GROUP BY 1, 2
		`)

		const byRepo = new Map<string, { repoFullName: string; confirmedCount: number; inferredCount: number }>()

		for (const row of rows as Array<Record<string, unknown>>) {
			const repoFullName = String(row.repo_full_name)
			let entry = byRepo.get(repoFullName)
			if (!entry) {
				entry = { repoFullName, confirmedCount: 0, inferredCount: 0 }
				byRepo.set(repoFullName, entry)
			}
			const count = Number.parseInt(String(row.commit_count), 10)
			if (row.attribution_method === 'confirmed') entry.confirmedCount = count
			else entry.inferredCount = count
		}

		return { data: Array.from(byRepo.values()), startDate, endDate }
	},
)
