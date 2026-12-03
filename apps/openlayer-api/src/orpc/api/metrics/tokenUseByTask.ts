import { tasksVisibleTo } from '@openlayer/db/authz'
import { NO_STAGE_KEY } from '@openlayer/openlayer-api-contract/api/metrics/stageSpendTrend'
import type { CodingAgent } from '@openlayer/schemas/coding-agent'
import { sql } from 'drizzle-orm'

import { mostProgressedStageSql } from '../../../effects/services/metrics/stage-attribution'
import { escapeLikePattern } from '../../../lib/escape-like-pattern'
import { apiBaseForAdvancedMetrics } from '../../base'
import { resolveMetricsRange } from './utils'

type TaskRow = {
	task_id: string
	name: string | null
	ticket_id: string | null
	session_count: number | string
	tokens: number | string
	cost_usd: number | string | null
	contributor_count: number | string
	model_count: number | string
	mode: string | null
	agents: Array<{ agent: string; tokens: number | string; cost_usd: number | string | null }> | null
	models: Array<{ model: string; tokens: number | string; cost_usd: number | string | null }> | null
	stages: Array<{ stage: string; tokens: number | string; cost_usd: number | string | null }> | null
	contributors: Array<{ user_id: string; tokens: number | string; cost_usd: number | string | null }> | null
	matched_task_count: number | string
	matched_tokens: number | string
	matched_cost_usd: number | string | null
	max_value: number | string | null
	cursor_value: number | string | null
}

/** Postgres returns bigint/numeric as strings. */
const num = (value: number | string | null | undefined): number =>
	value === null || value === undefined ? 0 : Number(value)

export const tokenUseByTaskProcedure = apiBaseForAdvancedMetrics.metrics.tokenUseByTask.handler(
	async ({ context, input }) => {
		const { db } = context.services

		const { startTimestamp, endTimestamp, startDate, endDate } = resolveMetricsRange(input)
		const { limit, cursor } = input

		// A bind parameter cannot name a column, so the ORDER BY column is a closed switch.
		const byCost = input.measure === 'cost'
		const rankColumn = byCost ? sql`cost_usd` : sql`tokens`

		// DESC on both keys keeps the keyset a plain row comparison; mixed directions need an OR the planner handles worse.
		// Cast to the column's own type: casting float8 cost_usd to numeric could put the boundary on the wrong side of the cursor row.
		const keyset = cursor
			? byCost
				? sql`WHERE (cost_usd, task_id) < (${cursor.value}::double precision, ${cursor.taskId})`
				: sql`WHERE (tokens, task_id) < (${cursor.value}::bigint, ${cursor.taskId})`
			: sql``

		const pattern = input.search ? `%${escapeLikePattern(input.search)}%` : null
		const searchFilter = pattern ? sql`WHERE (t.name ILIKE ${pattern} OR t.ticket_id ILIKE ${pattern})` : sql``

		const rows = await db.execute<TaskRow>(sql`
			WITH usage_rows AS (
				SELECT
					u.task_id,
					u.session_id,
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
					-- Each row names its task, so only tasks the caller can see; the team aggregates elsewhere name none.
					AND u.task_id IN (SELECT id FROM tasks WHERE ${tasksVisibleTo({ userId: context.auth.userId })})
			),
			per_task AS (
				SELECT
					ur.task_id,
					COUNT(DISTINCT ur.session_id)::int AS session_count,
					COALESCE(SUM(ur.total_tokens), 0)::bigint AS tokens,
					COALESCE(SUM(ur.cost_usd), 0) AS cost_usd,
					COUNT(DISTINCT ur.model)::int AS model_count,
					-- The task's own creator counts even when every session on it
					-- belongs to someone else — that handoff is precisely the case
					-- this count exists to surface.
					(
						SELECT COUNT(DISTINCT person)::int
						FROM UNNEST(
							ARRAY_AGG(DISTINCT ur.session_creator_user_id) || ARRAY[MAX(t.created_by)]
						) AS person
					) AS contributor_count
				FROM usage_rows ur
				JOIN tasks t ON t.id = ur.task_id
				${searchFilter}
				GROUP BY ur.task_id
			),
			with_totals AS (
				SELECT
					p.*,
					COUNT(*) OVER ()::int AS matched_task_count,
					SUM(p.tokens) OVER ()::bigint AS matched_tokens,
					SUM(p.cost_usd) OVER () AS matched_cost_usd,
					MAX(p.${rankColumn}) OVER () AS max_value
				FROM per_task p
			),
			ranked AS (
				SELECT * FROM with_totals
				${keyset}
				ORDER BY ${rankColumn} DESC, task_id DESC
				LIMIT ${limit}
			),
			agent_split AS (
				SELECT
					ur.task_id,
					ur.coding_agent AS agent,
					COALESCE(SUM(ur.total_tokens), 0)::bigint AS tokens,
					COALESCE(SUM(ur.cost_usd), 0) AS cost_usd
				FROM usage_rows ur
				WHERE ur.task_id IN (SELECT task_id FROM ranked)
				GROUP BY ur.task_id, ur.coding_agent
			),
			model_split AS (
				SELECT
					ur.task_id,
					ur.model,
					COALESCE(SUM(ur.total_tokens), 0)::bigint AS tokens,
					COALESCE(SUM(ur.cost_usd), 0) AS cost_usd
				FROM usage_rows ur
				WHERE ur.task_id IN (SELECT task_id FROM ranked)
				GROUP BY ur.task_id, ur.model
			),
			-- The label unnest runs once per SESSION on the page, not once per
			-- usage row, and only for sessions belonging to the ranked tasks —
			-- the same shape stageSpendTrend uses, scoped to one page.
			session_stage AS (
				SELECT s.id, ${mostProgressedStageSql()} AS stage
				FROM sessions s
				WHERE s.id IN (
					SELECT DISTINCT ur.session_id
					FROM usage_rows ur
					WHERE ur.task_id IN (SELECT task_id FROM ranked)
				)
			),
			stage_split AS (
				SELECT
					ur.task_id,
					COALESCE(ss.stage, ${NO_STAGE_KEY}) AS stage,
					COALESCE(SUM(ur.total_tokens), 0)::bigint AS tokens,
					COALESCE(SUM(ur.cost_usd), 0) AS cost_usd
				FROM usage_rows ur
				JOIN session_stage ss ON ss.id = ur.session_id
				WHERE ur.task_id IN (SELECT task_id FROM ranked)
				GROUP BY ur.task_id, 2
			),
			person_split AS (
				SELECT
					ur.task_id,
					ur.session_creator_user_id AS user_id,
					COALESCE(SUM(ur.total_tokens), 0)::bigint AS tokens,
					COALESCE(SUM(ur.cost_usd), 0) AS cost_usd
				FROM usage_rows ur
				WHERE ur.task_id IN (SELECT task_id FROM ranked)
				GROUP BY ur.task_id, ur.session_creator_user_id
			)
			SELECT
				r.task_id,
				t.name,
				t.ticket_id,
				r.session_count,
				r.tokens,
				r.cost_usd,
				r.contributor_count,
				r.model_count,
				r.matched_task_count,
				r.matched_tokens,
				r.matched_cost_usd,
				r.max_value,
				r.${rankColumn} AS cursor_value,
				COALESCE(
					(
						SELECT JSON_AGG(
							JSON_BUILD_OBJECT('agent', a.agent, 'tokens', a.tokens, 'cost_usd', a.cost_usd)
							ORDER BY a.tokens DESC
						)
						FROM agent_split a WHERE a.task_id = r.task_id
					),
					'[]'::json
				) AS agents,
				COALESCE(
					(
						SELECT JSON_AGG(
							JSON_BUILD_OBJECT('model', m.model, 'tokens', m.tokens, 'cost_usd', m.cost_usd)
							ORDER BY m.tokens DESC
						)
						FROM model_split m WHERE m.task_id = r.task_id
					),
					'[]'::json
				) AS models,
				t.workflow_type AS mode,
				COALESCE(
					(
						SELECT JSON_AGG(
							JSON_BUILD_OBJECT('stage', g.stage, 'tokens', g.tokens, 'cost_usd', g.cost_usd)
							ORDER BY g.tokens DESC
						)
						FROM stage_split g WHERE g.task_id = r.task_id
					),
					'[]'::json
				) AS stages,
				COALESCE(
					(
						SELECT JSON_AGG(
							JSON_BUILD_OBJECT('user_id', c.user_id, 'tokens', c.tokens, 'cost_usd', c.cost_usd)
							ORDER BY c.tokens DESC
						)
						FROM person_split c WHERE c.task_id = r.task_id
					),
					'[]'::json
				) AS contributors
			FROM ranked r
			JOIN tasks t ON t.id = r.task_id
			ORDER BY r.${rankColumn} DESC, r.task_id DESC
		`)

		const taskRows = rows

		const data = taskRows.map((row) => ({
			taskId: String(row.task_id),
			name: row.name ?? '',
			ticketId: row.ticket_id,
			sessionCount: num(row.session_count),
			tokens: num(row.tokens),
			costUsd: num(row.cost_usd),
			contributorCount: num(row.contributor_count),
			modelCount: num(row.model_count),
			agents: (row.agents ?? []).map((entry) => ({
				agent: entry.agent as CodingAgent,
				tokens: num(entry.tokens),
				costUsd: num(entry.cost_usd),
			})),
			models: (row.models ?? []).map((entry) => ({
				model: String(entry.model),
				tokens: num(entry.tokens),
				costUsd: num(entry.cost_usd),
			})),
			mode: String(row.mode ?? ''),
			stages: (row.stages ?? []).map((entry) => ({
				stage: String(entry.stage),
				tokens: num(entry.tokens),
				costUsd: num(entry.cost_usd),
			})),
			contributors: (row.contributors ?? []).map((entry) => ({
				userId: String(entry.user_id),
				tokens: num(entry.tokens),
				costUsd: num(entry.cost_usd),
			})),
		}))

		const totals = taskRows[0]
		const last = taskRows[taskRows.length - 1]
		// The driver returns int8 as a string and float8 as a number.
		const nextCursor =
			taskRows.length === limit && last ? { value: num(last.cursor_value), taskId: String(last.task_id) } : null

		return {
			data,
			measure: input.measure,
			nextCursor,
			matched: {
				taskCount: num(totals?.matched_task_count),
				tokens: num(totals?.matched_tokens),
				costUsd: num(totals?.matched_cost_usd),
			},
			maxValue: num(totals?.max_value),
			startDate,
			endDate,
		}
	},
)
