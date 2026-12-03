import { useHotkeys } from '@humanlayer/react-hotkeys-hook'

import type { TableSession } from '@/components/session-table/types'

export interface UseSessionTableHotkeysOptions {
	sessions: TableSession[]
	focusedSessionId: string | null
	editingSessionId: string | null
	scope: string
	enabled?: boolean

	onFocusNext: () => void
	onFocusPrevious: () => void

	onActivateSession: (session: TableSession) => void
	onStartEdit: (session: TableSession) => void
	onArchiveOrDiscard: (session: TableSession) => void
	onBypassPermissions: (sessionId: string) => void
}

export function useSessionTableHotkeys({
	sessions,
	focusedSessionId,
	editingSessionId,
	scope,
	enabled = true,
	onFocusNext,
	onFocusPrevious,
	onActivateSession,
	onStartEdit,
	onArchiveOrDiscard,
	onBypassPermissions,
}: UseSessionTableHotkeysOptions) {
	const focusedSession = sessions.find((s) => s.id === focusedSessionId) ?? null
	const isEditing = editingSessionId !== null
	const hasFocus = focusedSessionId !== null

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
		'enter',
		() => {
			if (focusedSession) {
				onActivateSession(focusedSession)
			}
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing && hasFocus,
		},
		[focusedSession, onActivateSession, isEditing],
	)

	useHotkeys(
		'shift+r',
		() => {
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
		[focusedSession, onStartEdit, isEditing],
	)

	useHotkeys(
		'e',
		() => {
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
		[focusedSession, onArchiveOrDiscard, isEditing],
	)

	useHotkeys(
		'g>e',
		() => {
			const lastSession = sessions[sessions.length - 1]
			if (lastSession) {
				onArchiveOrDiscard(lastSession)
			}
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing,
			preventDefault: true,
		},
		[sessions, onArchiveOrDiscard, isEditing],
	)

	useHotkeys(
		'alt+y, option+y',
		() => {
			if (focusedSessionId) {
				onBypassPermissions(focusedSessionId)
			}
		},
		{
			scopes: [scope],
			enabled: enabled && !isEditing && hasFocus,
			preventDefault: true,
		},
		[focusedSessionId, onBypassPermissions, isEditing],
	)

	return {
		focusedSession,
		isEditing,
	}
}
