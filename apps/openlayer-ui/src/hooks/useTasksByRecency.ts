import { eq, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { activityMinute } from '@/lib/activitySorting'
import type { KanbanSessionInput } from '@/lib/kanban/columnEngine'
import { isTaskEligible, matchesTaskScope, type TaskScope } from '@/lib/tasks/taskScope'

export interface TaskWithActivity {
	id: string
	name: string
	created_at: bigint | null
	updated_at: bigint | null
	archived: boolean
	is_draft: boolean
	project_id: string | null
	default_working_directory: string | null
	resource_owner_user_id: string | null
	latestSessionActivity: bigint | null
	sessionCount: number
	workflowSessions: WorkflowSessionInput[]
}

type WorkflowSessionInput = Pick<KanbanSessionInput, 'archived' | 'labels' | 'last_activity_at'>

type TaskRecencyFilter =
	| { kind: 'all' }
	| { kind: 'owned-by'; userId: string | null | undefined }
	| { kind: 'owned-by-or-has-sessions-from'; userId: string | null | undefined }
	| { kind: 'scope'; scope: TaskScope }

interface UseTasksByRecencyOptions {
	filter: TaskRecencyFilter
	limit?: number
	archived?: boolean
}

// Tasks and sessions are subscribed to separately and joined in a memo rather than through an
// indexed live-query join: session rows change constantly, and the query-pipeline join re-runs
// the whole task projection on every one of those writes.
export function useTasksByRecency({ filter, limit, archived = false }: UseTasksByRecencyOptions) {
	const filterKind = filter.kind
	const scope = filter.kind === 'scope' ? filter.scope : undefined
	const userId = filter.kind === 'owned-by' || filter.kind === 'owned-by-or-has-sessions-from' ? filter.userId : null
	const { tasksCollection, sessionsCollection } = useSync()

	// A caller that asked for owned-only tasks without a user id wants nothing;
	// keep the live query disabled rather than briefly leaking the whole org.
	const isDisabled = filterKind === 'owned-by' && !userId

	const { data: taskRows, isReady: tasksReady } = useLiveQuery(
		(q) => {
			if (isDisabled) return undefined
			return q
				.from({ tasks: tasksCollection })
				.where(({ tasks }) => eq(tasks.archived, archived))
				.select(({ tasks }) => ({
					id: tasks.id,
					name: tasks.name,
					created_at: tasks.created_at,
					updated_at: tasks.updated_at,
					archived: tasks.archived,
					is_draft: tasks.is_draft,
					project_id: tasks.project_id,
					default_working_directory: tasks.default_working_directory,
					resource_owner_user_id: tasks.resource_owner_user_id,
				}))
		},
		[tasksCollection, archived, isDisabled],
	)

	const { data: sessionRows, isReady: sessionsReady } = useLiveQuery(
		(q) => {
			if (isDisabled) return undefined
			return q.from({ sessions: sessionsCollection }).select(({ sessions }) => ({
				task_id: sessions.task_id,
				created_by: sessions.created_by,
				last_activity_at: sessions.last_activity_at,
				archived: sessions.archived,
				labels: sessions.labels,
			}))
		},
		[sessionsCollection, isDisabled],
	)

	const sessionsByTaskId = useMemo(() => {
		const map = new Map<string, Array<WorkflowSessionInput & { created_by: string | null }>>()
		for (const session of sessionRows ?? []) {
			if (!session.task_id) continue
			const bucket = map.get(session.task_id)
			const entry = {
				created_by: session.created_by,
				last_activity_at: session.last_activity_at,
				archived: session.archived,
				labels: session.labels,
			}
			if (bucket) bucket.push(entry)
			else map.set(session.task_id, [entry])
		}
		return map
	}, [sessionRows])

	const sortedTasks = useMemo<TaskWithActivity[]>(() => {
		if (!taskRows) return []

		const rows: TaskWithActivity[] = []
		for (const task of taskRows) {
			const sessions = sessionsByTaskId.get(task.id) ?? []

			if (scope) {
				if (!isTaskEligible(task, scope)) continue
				if (
					!matchesTaskScope(
						task,
						sessions.map((session) => session.created_by),
						scope,
					)
				)
					continue
			} else {
				// Drafts live in the Drafts tab, but archived drafts stay visible in the
				// archive so users can see what they discarded.
				if (!archived && task.is_draft) continue

				if (filterKind === 'owned-by-or-has-sessions-from' && userId) {
					const isMine =
						task.resource_owner_user_id === userId ||
						sessions.some((session) => session.created_by === userId)
					if (!isMine) continue
				} else if (filterKind === 'owned-by' && userId) {
					if (task.resource_owner_user_id !== userId) continue
				}
			}

			let latestSessionActivity: bigint | null = null
			for (const session of sessions) {
				const activity = session.last_activity_at
				if (activity === null || activity === undefined) continue
				if (latestSessionActivity === null || activity > latestSessionActivity) {
					latestSessionActivity = activity
				}
			}

			rows.push({ ...task, latestSessionActivity, sessionCount: sessions.length, workflowSessions: sessions })
		}

		// Activity-minute bucketing stabilizes order during parallel execution.
		rows.sort((a, b) => {
			const minuteA = activityMinute(a.latestSessionActivity ?? a.updated_at ?? 0)
			const minuteB = activityMinute(b.latestSessionActivity ?? b.updated_at ?? 0)
			if (minuteB !== minuteA) return minuteB - minuteA
			return Number(b.created_at) - Number(a.created_at)
		})

		return limit !== undefined && limit > 0 ? rows.slice(0, limit) : rows
	}, [taskRows, sessionsByTaskId, filterKind, scope, userId, archived, limit])

	return {
		// Both subscriptions gate readiness. Reporting ready on tasks alone would briefly show every
		// task with no sessions: zero counts, stale recency, and every Grouped List row in Todo / Draft.
		isReady: tasksReady && sessionsReady,
		tasks: sortedTasks,
	}
}
