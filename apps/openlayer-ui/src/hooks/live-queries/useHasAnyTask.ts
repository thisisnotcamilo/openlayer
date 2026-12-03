import { useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'

export function useHasAnyOrgTask(): { hasTask: boolean; isReady: boolean } {
	const { tasksCollection } = useSync()

	const { data, isReady } = useLiveQuery(
		(q) => q.from({ tasks: tasksCollection }).select(({ tasks }) => ({ id: tasks.id })),
		[tasksCollection],
	)

	return { hasTask: (data?.length ?? 0) > 0, isReady }
}
