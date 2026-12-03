import { useAuth } from '@openlayer/auth-client/react'
import { BypassPermissionsDialog } from '@openlayer/ui/components/bypass-permissions-dialog'
import { useNavigate } from '@tanstack/react-router'
import { Archive } from 'lucide-react'
import { useMemo } from 'react'

import { HotkeyScopeBoundary } from '@/components/HotkeyScopeBoundary'
import { SessionTable } from '@/components/session-table/SessionTable'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { useActiveSessions } from '@/hooks/live-queries/useActiveSessions'
import { useCommandPaletteStore } from '@/hooks/stores/commandPaletteStore'
import { useFocusStore } from '@/hooks/stores/focusStore'
import { useUnreadStore } from '@/hooks/stores/unreadStore'
import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { useSessionListFocusNav, useSessionRowActions } from '@/hooks/useSessionRowActions'
import { useSessionTableHotkeys } from '@/hooks/useSessionTableHotkeys'
import { toTableSession } from '@/utils/session-transforms'

export function ActiveSessionsTab() {
	const navigate = useNavigate()
	const { user } = useAuth()
	const activeSessions = useActiveSessions(user?.id)
	const unreadSessionIds = useUnreadStore((s) => s.unreadSessionIds)
	const hasFocusedSession = useFocusStore((s) => s.focusedSessionId !== null)

	const sessions = useMemo(
		() =>
			activeSessions.map((s) => ({
				...toTableSession(s),
				isUnread: unreadSessionIds.has(s.id),
			})),
		[activeSessions, unreadSessionIds],
	)

	const actions = useSessionRowActions(sessions)
	const focusNav = useSessionListFocusNav(sessions)

	const handleArchiveOrDiscardById = actions.handleArchiveOrDiscardById
	useCommandPaletteAction({
		id: 'archive-session',
		label: 'Archive session',
		icon: Archive,
		shortcut: 'E',
		enabled: hasFocusedSession,
		onSelect: () => {
			const sessionId = useFocusStore.getState().focusedSessionId
			if (sessionId) handleArchiveOrDiscardById(sessionId)
		},
	})

	useSessionTableHotkeys({
		sessions,
		editingSessionId: actions.editingSessionId,
		scope: HOTKEY_SCOPES.SESSIONS_LIST,
		onFocusNext: focusNav.handleFocusNext,
		onFocusPrevious: focusNav.handleFocusPrevious,
		onFocusFirst: focusNav.handleFocusFirst,
		onFocusLast: focusNav.handleFocusLast,
		onActivateSession: actions.handleActivateSession,
		onActivateDraft: actions.handleActivateDraft,
		onStartEdit: actions.handleStartEdit,
		onArchiveOrDiscard: actions.handleArchiveOrDiscard,
		onBypassPermissions: actions.handleBypassPermissions,
		onAutoAcceptEdits: actions.handleAutoAcceptEdits,
	})

	return (
		<>
			<SessionTable
				sessions={sessions}
				isArchivedView={false}
				isDraftsView={false}
				editingSessionId={actions.editingSessionId}
				onEditingChange={actions.setEditingSessionId}
				onFocusSession={actions.handleFocusSession}
				onBlurSession={actions.handleBlurSession}
				onActivateSession={actions.handleActivateSession}
				onActivateDraft={actions.handleActivateDraft}
				onSaveTitle={actions.handleSaveTitle}
				onOpenArchiveDialog={actions.handleArchiveOrDiscard}
				onOpenBypassDialog={actions.handleOpenBypassSessionDialog}
				onCreateSession={() => navigate({ to: '/sessions/draft' })}
				onOpenCommandPalette={() => useCommandPaletteStore.getState().open()}
				onNavigateToSessions={() => navigate({ to: '/sessions', search: { tab: 'sessions' } })}
			/>

			<HotkeyScopeBoundary
				scope={HOTKEY_SCOPES.BYPASS_PERMISSIONS_DIALOG}
				isActive={actions.bypassDialogOpen}
				rootScopeDisabled={true}
				componentName="BypassPermissionsDialog"
			>
				<BypassPermissionsDialog
					open={actions.bypassDialogOpen}
					onOpenChange={actions.setBypassDialogOpen}
					onConfirm={actions.handleBypassConfirm}
					sessionCount={actions.bypassSessionCount}
					hotkeyScope={HOTKEY_SCOPES.BYPASS_PERMISSIONS_DIALOG}
				/>
			</HotkeyScopeBoundary>
		</>
	)
}
