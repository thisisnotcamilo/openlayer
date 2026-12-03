import type { Session } from '@openlayer/db/tables/sessions'
import { eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useSessionPermissions } from '@/hooks/useSessionPermissions'
import { useTaskPermissionsById } from '@/hooks/useTaskPermissionsById'
import { useUserInfo } from '@/hooks/useUserInfo'

export function useSessionRow(sessionId: string | undefined): Session | null {
	const { sessionsCollection } = useSync()
	const sessionQuery = useLiveQuery(
		(q) =>
			sessionId
				? q.from({ sessions: sessionsCollection }).where(({ sessions }) => eq(sessions.id, sessionId))
				: undefined,
		[sessionsCollection, sessionId],
	)
	return (sessionQuery.data?.[0] as Session | undefined) ?? null
}

/**
 * Bulk comment actions follow the server's rule: sending to a session needs prompt access to that
 * session, and resolving every thread needs prompt access to the task.
 */
export function useCommentBulkActionAccess({
	taskId,
	sessionId,
}: {
	taskId: string | null | undefined
	sessionId: string | undefined
}) {
	const { userId } = useUserInfo()
	const { access: accessToTask, canResolveAnyThread } = useTaskPermissionsById(taskId)
	const session = useSessionRow(sessionId)
	const multiplayerPromptingEnabled = useSettingsStore((state) => state.orgSettings.multiplayerPromptingEnabled)
	const { canSendPrompt } = useSessionPermissions(
		session ?? undefined,
		userId,
		accessToTask,
		multiplayerPromptingEnabled,
	)
	return { session, canSendToSession: canSendPrompt, canResolveAll: canResolveAnyThread }
}
