import { useHotkeys } from '@humanlayer/react-hotkeys-hook'

import type { TableSession } from '@/components/session-table/types'
import { useArchiveHotkey } from '@/hooks/hotkeys/useArchiveHotkey'
import { useFocusStore } from '@/hooks/stores/focusStore'
import { hotkeysCatalog } from '@/hotkeysCatalog'
import { copySessionDeepLink } from '@/utils/sharing-links'

import type { HotkeyScope } from './hotkeys/scopes'

export interface UseSessionTableHotkeysOptions {
	sessions: TableSession[]
	editingSessionId: string | null
	scope: HotkeyScope
	enabled?: boolean

	onFocusNext: () => void
	onFocusPrevious: () => void
	onFocusFirst: () => void
	onFocusLast: () => void

	onActivateSession: (session: TableSession) => void
	onActivateDraft?: (session: TableSession) => void
	onStartEdit: (session: TableSession) => void
	onArchiveOrDiscard: (session: TableSession) => void
	onBypassPermissions: (sessionId: string) => void
	onAutoAcceptEdits?: (sessionId: string) => void
}

export function useSessionTableHotkeys({
	sessions,
	editingSessionId,
	scope,
	enabled = true,
	onFocusNext,
	onFocusPrevious,
	onFocusFirst,
	onFocusLast,
	onActivateSession,
	onActivateDraft,
	onStartEdit,
	onArchiveOrDiscard,
	onBypassPermissions,
	onAutoAcceptEdits,
}: UseSessionTableHotkeysOptions) {
	const isEditing = editingSessionId !== null
	const hasFocus = useFocusStore((state) => state.focusedSessionId !== null)
	const hasCopyableSessions = sessions.some((session) => session.status !== 'draft')
	const getFocusedSession = () => {
		const focusedSessionId = useFocusStore.getState().focusedSessionId
		return sessions.find((session) => session.id === focusedSessionId) ?? null
	}

	useHotkeys(
		'j, ArrowDown',
		() => onFocusNext(),
		{
			scopes: [scope],
			enabled: enabled && !isEditing,
		},
		[onFocusNext, isEditing],
	)

	useHotkeys(
		'k, ArrowUp',
		() => onFocusPrevious(),
		{
			scopes: [scope],
			enabled: enabled && !isEditing,
		},
		[onFocusPrevious, isEditing],
	)

	useHotkeys(
		'g>g',
		() => onFocusFirst(),
		{
			scopes: [scope],
			enabled: enabled && !isEditing,
			enableOnFormTags: false,
			preventDefault: true,
		},
		[onFocusFirst, isEditing],
	)

	useHotkeys(
		'shift+g',
		() => onFocusLast(),
		{
			scopes: [scope],
			enabled: enabled && !isEditing,
			enableOnFormTags: false,
			preventDefault: true,
		},
		[onFocusLast, isEditing],
	)

	useHotkeys(
		'enter',
		() => {
			const focusedSession = getFocusedSession()
			if (focusedSession) {
				if (focusedSession.status === 'draft' && onActivateDraft) {
					onActivateDraft(focusedSession)
				} else {
					onActivateSession(focusedSession)
				}
			}
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing && hasFocus,
		},
		[sessions, onActivateSession, onActivateDraft, isEditing],
	)

	useHotkeys(
		'shift+r',
		() => {
			const focusedSession = getFocusedSession()
			if (focusedSession) {
				onStartEdit(focusedSession)
			}
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing && hasFocus,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[sessions, onStartEdit, isEditing],
	)

	useArchiveHotkey(
		() => {
			const focusedSession = getFocusedSession()
			if (focusedSession) {
				onArchiveOrDiscard(focusedSession)
			}
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing && hasFocus,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[sessions, onArchiveOrDiscard, isEditing],
	)

	useHotkeys(
		'alt+y, option+y',
		() => {
			const focusedSession = getFocusedSession()
			if (focusedSession) {
				onBypassPermissions(focusedSession.id)
			}
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing && hasFocus,
			preventDefault: true,
		},
		[sessions, onBypassPermissions, isEditing],
	)

	useHotkeys(
		'alt+a, option+a',
		() => {
			const focusedSession = getFocusedSession()
			if (focusedSession) {
				onAutoAcceptEdits?.(focusedSession.id)
			}
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing && hasFocus,
			preventDefault: true,
		},
		[sessions, onAutoAcceptEdits, isEditing],
	)

	useHotkeys(
		hotkeysCatalog.global.shortcuts.copyPrimaryUrl.reactHotkeys,
		(e) => {
			e.preventDefault()
			const focusedSession = getFocusedSession()
			if (focusedSession && focusedSession.status !== 'draft') void copySessionDeepLink(focusedSession.id)
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing && hasFocus && hasCopyableSessions,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[sessions, isEditing, enabled, hasCopyableSessions],
	)
}
