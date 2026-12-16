import { eq, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { tasksByRecency, type TaskWithActivity, type TasksByRecencyOptions } from '@/lib/tasks/tasksByRecency'

export type { TaskWithActivity }

// Tasks and sessions are subscribed to separately and joined in a memo rather than through an
// indexed live-query join: session rows change constantly, and the query-pipeline join re-runs
// the whole task projection on every one of those writes.
export function useTasksByRecency({ filter, limit, archived = false }: TasksByRecencyOptions) {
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

	const sortedTasks = useMemo<TaskWithActivity[]>(
		() => (taskRows ? tasksByRecency(taskRows, sessionRows ?? [], { filter, archived, limit }) : []),
		// `filter` is a fresh object each render; its parts are the dependencies.
		[taskRows, sessionRows, filterKind, scope, userId, archived, limit],
	)

	return {
		// Both subscriptions gate readiness. Reporting ready on tasks alone would briefly show every
		// task with no sessions: zero counts, stale recency, and every Grouped List row in Todo / Draft.
		isReady: tasksReady && sessionsReady,
		tasks: sortedTasks,
	}
}
