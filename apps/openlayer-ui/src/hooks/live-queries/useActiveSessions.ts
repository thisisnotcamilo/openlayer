import { and, eq, not, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { compareSessionsByActivityMinute } from '@/lib/activitySorting'

export function useActiveSessions(userId?: string | null) {
	const { sessionsCollection, tasksCollection } = useSync()
	const { data: activeSessions } = useLiveQuery(
		(q) => {
			if (!userId) return undefined
			return q
				.from({ sessions: sessionsCollection })
				.leftJoin({ tasks: tasksCollection }, ({ sessions, tasks }) => eq(sessions.task_id, tasks.id))
				.where(({ sessions }) =>
					and(
						not(eq(sessions.archived, true)),
						not(eq(sessions.status, 'draft')),
						eq(sessions.resource_owner_user_id, userId),
					),
				)
				.select(({ sessions, tasks }) => ({
					id: sessions.id,
					status: sessions.status,
					title: sessions.title,
					summary: sessions.summary,
					prompt: sessions.prompt,
					model: sessions.model,
					working_directory: sessions.working_directory,
					created_at: sessions.created_at,
					last_activity_at: sessions.last_activity_at,
					archived: sessions.archived,
					permissions_mode: sessions.permissions_mode,
					task_id: sessions.task_id,
					labels: sessions.labels,
					taskName: tasks?.name,
				}))
		},
		[sessionsCollection, tasksCollection, userId],
	)

	const sortedSessions = useMemo(() => {
		if (!activeSessions) return []
		return [...activeSessions].sort(compareSessionsByActivityMinute)
	}, [activeSessions])

	return sortedSessions
}
