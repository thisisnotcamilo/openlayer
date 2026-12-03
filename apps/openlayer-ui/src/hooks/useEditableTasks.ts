import { and, eq, max, or, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { byRecentActivityBucket } from '@/lib/activitySorting'

interface EditableTask {
	id: string
	name: string
	created_at: bigint | null
	updated_at: bigint | null
	default_working_directory: string | null
	resource_owner_user_id: string | null
	latestSessionActivity: bigint | null
}

interface UseEditableTasksOptions {
	limit?: number
	userId: string | null
}

export function useEditableTasks(options: UseEditableTasksOptions) {
	const { limit, userId } = options
	const { tasksCollection, sessionsCollection, taskUserAclsCollection, taskOrganizationAclsCollection } = useSync()

	const { data, isReady } = useLiveQuery(
		(q) => {
			if (!userId) return undefined

			let query = q
				.from({ tasks: tasksCollection })
				.leftJoin({ userAcl: taskUserAclsCollection }, ({ tasks, userAcl }) => eq(tasks.id, userAcl.task_id))
				.leftJoin({ orgAcl: taskOrganizationAclsCollection }, ({ tasks, orgAcl }) =>
					eq(tasks.id, orgAcl.task_id),
				)
				.leftJoin({ sessions: sessionsCollection }, ({ tasks, sessions }) => eq(tasks.id, sessions.task_id))
				.where(({ tasks, userAcl, orgAcl }) =>
					and(
						eq(tasks.archived, false),
						or(
							eq(tasks.resource_owner_user_id, userId),
							and(eq(userAcl.subject_user_id, userId), eq(userAcl.permission_level, 'edit')),
							eq(orgAcl.permission_level, 'edit'),
						),
					),
				)
				.select(({ tasks, sessions }) => ({
					id: tasks.id,
					name: tasks.name,
					created_at: tasks.created_at,
					updated_at: tasks.updated_at,
					default_working_directory: tasks.default_working_directory,
					resource_owner_user_id: tasks.resource_owner_user_id,
					latestSessionActivity: max(sessions?.last_activity_at),
				}))
				.groupBy(({ tasks }) => [
					tasks.id,
					tasks.name,
					tasks.created_at,
					tasks.updated_at,
					tasks.default_working_directory,
					tasks.resource_owner_user_id,
				])
				.orderBy(({ tasks }) => tasks.updated_at, 'desc')

			if (limit !== undefined && limit > 0) {
				query = query.limit(limit)
			}

			return query
		},
		[tasksCollection, sessionsCollection, taskUserAclsCollection, taskOrganizationAclsCollection, userId, limit],
	)

	const sortedTasks = useMemo(() => {
		if (!data) return []
		return [...data].sort(byRecentActivityBucket((task) => task.latestSessionActivity || task.updated_at))
	}, [data])

	return {
		tasks: (sortedTasks ?? []) as EditableTask[],
		isReady,
	}
}
