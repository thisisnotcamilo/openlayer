import { eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'
import { useTaskPermissions } from '@/hooks/useTaskPermissions'
import { useUserInfo } from '@/hooks/useUserInfo'

/** The signed-in user's permissions on a task known only by id, read from the synced task and grants. */
export function useTaskPermissionsById(taskId: string | null | undefined) {
	const { tasksCollection } = useSync()
	const { userId } = useUserInfo()
	const { data: taskRows } = useLiveQuery(
		(q) => (taskId ? q.from({ tasks: tasksCollection }).where(({ tasks }) => eq(tasks.id, taskId)) : undefined),
		[tasksCollection, taskId],
	)
	return useTaskPermissions(taskRows?.[0], userId)
}
