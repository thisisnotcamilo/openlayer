import { useTaskDiffReviewMarksStore } from '@/hooks/stores/taskDiffReviewMarksStore'
import { useTerminalStore } from '@/hooks/stores/terminalStore'
import { cleanupPtyForSession } from '@/integrations/desktop/pty'
import { showUndoToast } from '@/utils/undoToast'

import type { createTaskActions } from './tasks'

export interface ArchiveTaskWithCleanupParams {
	taskActions: ReturnType<typeof createTaskActions>
	taskId: string
	taskName: string
	archived: boolean
	sessionIds: string[]
}

export function archiveTaskWithCleanup({
	taskActions,
	taskId,
	taskName,
	archived,
	sessionIds,
}: ArchiveTaskWithCleanupParams): void {
	taskActions.archiveTask({ taskId, archived, cascadeToSessions: true, sessionIds })

	if (archived) {
		useTerminalStore.getState().clearTerminalState(`task-${taskId}`)
		useTaskDiffReviewMarksStore.getState().clearTask(taskId)
		cleanupPtyForSession(`task-${taskId}`)
		for (const sid of sessionIds) {
			cleanupPtyForSession(sid)
			useTerminalStore.getState().clearTerminalState(sid)
		}
	}

	const sessionCount = sessionIds.length
	const sessionSuffix = sessionCount > 0 ? ` + ${sessionCount} session${sessionCount !== 1 ? 's' : ''}` : ''

	showUndoToast({
		type: archived ? 'archive_task' : 'unarchive_task',
		entityId: taskId,
		title: archived ? 'Task Archived' : 'Task Un-archived',
		description: `${taskName}${sessionSuffix}`,
		onUndo: () => {
			taskActions.archiveTask({ taskId, archived: !archived, cascadeToSessions: true, sessionIds })
		},
	})
}
