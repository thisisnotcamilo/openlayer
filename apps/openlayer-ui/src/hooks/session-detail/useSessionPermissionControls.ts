import type { PermissionsModeNoBypass } from '@openlayer/ui/constants/permission-modes'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { usePermissionNudge } from '@/hooks/usePermissionNudge'
import type { useSessionActions } from '@/hooks/useSessionActions'
import { logger } from '@/lib/logger'

import type { SessionDetailSession } from './useSessionDetailData'

export function useSessionPermissionControls({
	sessionId,
	session,
	sessionActions,
	approvals,
}: {
	sessionId: string
	session: SessionDetailSession | undefined
	sessionActions: ReturnType<typeof useSessionActions>
	approvals: Array<{ status: string }> | undefined
}) {
	const [bypassDialogOpen, setBypassDialogOpen] = useState(false)
	const bypassNudgeSilenced = useSettingsStore((s) => s.bypassNudgeSilenced)
	const setBypassNudgeSilenced = useSettingsStore((s) => s.setBypassNudgeSilenced)

	const { nudgeOpen: bypassNudgeOpen, dismissNudge: dismissBypassNudge } = usePermissionNudge({
		sessionId,
		approvals,
		silenced: bypassNudgeSilenced,
		permissionsMode: session?.permissions_mode ?? 'default',
	})

	const handleBypassPermissions = useCallback(() => {
		if (!session) return

		const currentMode = session.permissions_mode

		if (currentMode === 'bypass') {
			const transaction = sessionActions.updateSessionPermissions({
				sessionId: session.id,
				permissionsMode: 'default',
			})

			transaction.isPersisted.promise.catch((error) => {
				toast.error('Could not disable bypass permissions. The change was undone.')
				logger.error(error, {
					action: 'updateSessionPermissions',
					sessionId: session.id,
					taskId: session.task_id,
				})
			})
		} else {
			setBypassDialogOpen(true)
		}
	}, [session, sessionActions])

	const handleBypassConfirm = useCallback(() => {
		if (!session) return

		const transaction = sessionActions.updateSessionPermissions({
			sessionId: session.id,
			permissionsMode: 'bypass',
		})

		// No toast: the red ShieldOff icon is the feedback
		setBypassDialogOpen(false)

		transaction.isPersisted.promise.catch((error) => {
			toast.error('Could not enable bypass permissions. The change was undone.')
			logger.error(error, { action: 'updateSessionPermissions', sessionId: session.id, taskId: session.task_id })
		})
	}, [session, sessionActions])

	const handlePermissionModeChange = useCallback(
		(mode: PermissionsModeNoBypass) => {
			if (!session) return
			sessionActions
				.updateSessionPermissions({ sessionId: session.id, permissionsMode: mode })
				.isPersisted.promise.catch((error) => {
					toast.error('Could not update auto-accept settings. The change was undone.')
					logger.error(error, {
						action: 'updateSessionPermissions',
						sessionId: session.id,
						taskId: session.task_id,
					})
				})
		},
		[session, sessionActions],
	)

	const handleAutoAcceptToggle = useCallback(() => {
		if (!session) return
		const current = session.permissions_mode as PermissionsModeNoBypass
		handlePermissionModeChange(current === 'accept_edits' ? 'default' : 'accept_edits')
	}, [session, handlePermissionModeChange])

	return {
		bypassDialogOpen,
		setBypassDialogOpen,
		bypassNudgeOpen,
		dismissBypassNudge,
		setBypassNudgeSilenced,
		handleBypassPermissions,
		handleBypassConfirm,
		handlePermissionModeChange,
		handleAutoAcceptToggle,
	}
}
