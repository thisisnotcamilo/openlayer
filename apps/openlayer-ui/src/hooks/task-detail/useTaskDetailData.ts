import { useAuth } from '@openlayer/auth-client/react'
import { eq, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import { useSync, useSyncInternal } from '@/components/providers/SyncProvider'
import type { TableSession } from '@/components/session-table/types'
import { useTaskWorkspaceSetup } from '@/hooks/live-queries/useTaskWorkspaceSetup'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useUnreadStore } from '@/hooks/stores/unreadStore'
import { computeSessionPermissions } from '@/hooks/useSessionPermissions'
import { useTaskPermissions } from '@/hooks/useTaskPermissions'
import { useTaskSettings } from '@/hooks/useTaskSettings'
import { compareSessionsByActivityMinute } from '@/lib/activitySorting'
import { getWorkflowPhases } from '@/lib/workflow-phases'
import { useOpenlayerApi } from '@/orpc/client'
import { toTableSession } from '@/utils/session-transforms'

export function useTaskDetailData(taskId: string) {
	const { tasksCollection, sessionsCollection, taskUserSettingsCollection } = useSync()
	const { syncAuthReady } = useSyncInternal()
	const { client } = useOpenlayerApi()

	const {
		data: taskData,
		isReady: isTaskQueryReady,
		isLoading: isTaskLoading,
	} = useLiveQuery(
		(q) => q.from({ tasks: tasksCollection }).where(({ tasks }) => eq(tasks.id, taskId)),
		[tasksCollection, taskId],
	)
	const task = taskData?.[0]
	// Electric marks a shape ready on any error, the missing access token included, so a
	// collection that never authenticated reports ready with zero rows. The page turns this
	// flag into "Task not found", so hold it until sync can authenticate.
	const isTaskReady = isTaskQueryReady && syncAuthReady

	const { user, administers } = useAuth()
	const { isOwner, canEditTask, canCreateSession, access } = useTaskPermissions(task, user?.id)

	const {
		isOwner: isTaskOwner,
		taskWorkingDirectory: resolvedWorkingDirectory,
		userHostId,
		userWorkspaceBaseDirectory,
		hasUserSettings,
	} = useTaskSettings({
		task,
		userId: user?.id,
		taskUserSettingsCollection,
		tasksCollection,
		api: { tasks: client.tasks },
	})

	const { data: sessionData, isReady: sessionsReady } = useLiveQuery(
		(q) => q.from({ sessions: sessionsCollection }).where(({ sessions }) => eq(sessions.task_id, taskId)),
		[sessionsCollection, taskId],
	)

	const unreadSessionIds = useUnreadStore((s) => s.unreadSessionIds)
	const multiplayerPromptingEnabled = useSettingsStore((state) => state.orgSettings.multiplayerPromptingEnabled)

	const sessions: TableSession[] = useMemo(() => {
		if (!sessionsReady || !sessionData) return []
		return [...sessionData]
			.sort((a, b) => {
				if (a.archived !== b.archived) return a.archived ? 1 : -1
				return compareSessionsByActivityMinute(a, b)
			})
			.map((s) => {
				const { canManageSession, canSendPrompt } = computeSessionPermissions(
					s,
					user?.id,
					access,
					multiplayerPromptingEnabled,
				)
				return {
					...toTableSession(s),
					taskName: task?.name,
					isUnread: unreadSessionIds.has(s.id),
					canManage: canManageSession,
					canPrompt: canSendPrompt,
				}
			})
	}, [sessionData, task?.name, sessionsReady, unreadSessionIds, user?.id, access, multiplayerPromptingEnabled])

	const hasWorkflowGraph = useMemo(
		() => getWorkflowPhases(task?.workflow_type ?? null, task?.worktree_timing ?? null).length > 0,
		[task?.workflow_type, task?.worktree_timing],
	)
	const workspaceSetup = useTaskWorkspaceSetup(
		taskId,
		userHostId,
		task?.workspace_spec?.setupBlocksFirstSession ?? false,
	)

	return {
		task,
		isTaskReady,
		isTaskLoading,
		userId: user?.id,
		isOwner,
		canEditTask,
		canRenameTask: isOwner || administers,
		canCreateSession,
		isTaskOwner,
		userHostId,
		userWorkspaceBaseDirectory,
		hasUserSettings,
		resolvedWorkingDirectory,
		sessions,
		hasWorkflowGraph,
		workspaceSetup,
	}
}

export type TaskDetailTask = NonNullable<ReturnType<typeof useTaskDetailData>['task']>
