import { eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'

export function useTaskArtifactsPrefetch(taskId: string | null | undefined) {
	const { artifactsCollection } = useSync()

	useLiveQuery(
		(q) =>
			taskId
				? q.from({ artifacts: artifactsCollection }).where(({ artifacts }) => eq(artifacts.task_id, taskId))
				: undefined,
		[artifactsCollection, taskId],
	)
}
