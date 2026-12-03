import { Access, hasAccess, type SessionAccessFacts, sessionAccess } from '@openlayer/db/authz'
import { useMemo } from 'react'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useMultiplayerPromptingNow } from '@/hooks/useMultiplayerPromptingNow'
import { useTaskPermissions } from '@/hooks/useTaskPermissions'

export type SessionLike = SessionAccessFacts

export function computeSessionPermissions(
	session: SessionLike | undefined,
	userId: string | undefined,
	accessToTask: Access,
	multiplayerPromptingEnabled: boolean,
	nowMillis = Date.now(),
) {
	const accessLevel =
		session && userId
			? sessionAccess(userId, session, accessToTask, multiplayerPromptingEnabled, nowMillis)
			: Access.none
	const canPrompt = hasAccess(accessLevel, Access.prompt)
	return {
		accessLevel,
		canManageSession: accessLevel === Access.owner,
		canSendPrompt: canPrompt,
		canResolveApproval: canPrompt,
	}
}

export function useSessionPermissions(
	session: SessionLike | undefined,
	userId: string | undefined,
	accessToTask: Access,
	multiplayerPromptingEnabled: boolean,
) {
	const nowMillis = useMultiplayerPromptingNow(session?.multiplayer_prompting_expires_at)
	return useMemo(
		() => computeSessionPermissions(session, userId, accessToTask, multiplayerPromptingEnabled, nowMillis),
		[session, userId, accessToTask, multiplayerPromptingEnabled, nowMillis],
	)
}

/** Session permissions for a user, with task access read from the synced task grants and the org setting. */
export function useSessionAccess(session: SessionLike | undefined, userId: string | undefined) {
	const taskForPermissionCheck = useMemo(
		() =>
			session?.task_id
				? { id: session.task_id, resource_owner_user_id: session.resource_owner_user_id }
				: undefined,
		[session?.task_id, session?.resource_owner_user_id],
	)
	const { access: accessToTask, canCreateSession: canCreateTaskSession } = useTaskPermissions(
		taskForPermissionCheck,
		userId,
	)
	const multiplayerPromptingEnabled = useSettingsStore((state) => state.orgSettings.multiplayerPromptingEnabled)
	const permissions = useSessionPermissions(session, userId, accessToTask, multiplayerPromptingEnabled)
	return { ...permissions, canCreateTaskSession }
}
