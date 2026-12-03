import { eq, useLiveQuery } from '@tanstack/react-db'

import { useSync, useSyncInternal } from '@/components/providers/SyncProvider'
import { useTaskDiffReviewMarksStore } from '@/hooks/stores/taskDiffReviewMarksStore'
import { useMountEffect } from '@/hooks/useMountEffect'

// Catches tasks archived from another device or the CLI; this app's own archive actions clear their marks.
export function TaskDiffReviewMarksPruner() {
	const { tasksCollection } = useSync()
	const { syncAuthReady } = useSyncInternal()
	const { data: archivedTasks, isReady } = useLiveQuery(
		(q) =>
			q
				.from({ tasks: tasksCollection })
				.where(({ tasks }) => eq(tasks.archived, true))
				.select(({ tasks }) => ({ id: tasks.id })),
		[tasksCollection],
	)
	// Pruning only archived tasks keeps an empty or failed list harmless.
	if (!syncAuthReady || !isReady) return null
	return <PruneArchivedTaskMarks archivedTaskIds={archivedTasks.map((task) => task.id)} />
}

function PruneArchivedTaskMarks({ archivedTaskIds }: { archivedTaskIds: readonly string[] }) {
	useMountEffect(() => {
		useTaskDiffReviewMarksStore.getState().pruneTasks(new Set(archivedTaskIds))
	})
	return null
}
