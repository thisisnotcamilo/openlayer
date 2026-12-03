import { and, eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'
import { useTaskWorkspaceView } from '@/hooks/live-queries/useTaskWorkspaceView'
import { resolveWorkspaceBaseDirectory } from '@/lib/workspace-launch'

/**
 * Falls back to the snapshot's unexpanded `~/...` base because openFileInEditor
 * expands `~` against the local home. Null for single-repo tasks and while rows sync.
 */
export function useWorkspaceBaseDirectory(
	taskId: string | null | undefined,
	userId: string | undefined,
): string | null {
	const { tasksCollection, taskUserSettingsCollection } = useSync()

	const { data: taskData } = useLiveQuery(
		(q) => {
			if (!taskId) return undefined
			return q.from({ tasks: tasksCollection }).where(({ tasks }) => eq(tasks.id, taskId))
		},
		[tasksCollection, taskId],
	)
	const task = taskData?.[0]

	const { data: settingsData } = useLiveQuery(
		(q) => {
			if (!taskId || !userId) return undefined
			return q
				.from({ settings: taskUserSettingsCollection })
				.where(({ settings }) => and(eq(settings.task_id, taskId), eq(settings.user_id, userId)))
		},
		[taskUserSettingsCollection, taskId, userId],
	)
	const userWorkspaceBaseDirectory = settingsData?.[0]?.workspace_base_directory ?? null
	const workspaceView = useTaskWorkspaceView(
		task
			? { ...task, workspace_spec: task.workspace_spec ?? null, workspace_state: task.workspace_state ?? null }
			: null,
		settingsData?.[0]?.host_id,
	)

	return resolveWorkspaceBaseDirectory(workspaceView, userWorkspaceBaseDirectory)
}
