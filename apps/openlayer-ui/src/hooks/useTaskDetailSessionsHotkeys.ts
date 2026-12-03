import type { TableSession } from '@/components/session-table/types'
import { useAppHotkeys } from '@/hooks/hotkeys/useAppHotkeys'
import { useArchiveHotkey } from '@/hooks/hotkeys/useArchiveHotkey'
import { useFocusStore } from '@/hooks/stores/focusStore'

import type { HotkeyScope } from './hotkeys/scopes'

export interface UseTaskDetailSessionsHotkeysOptions {
	sessions: TableSession[]
	scopes: HotkeyScope[]
	enabled?: boolean

	onFocusNext: () => void
	onFocusPrevious: () => void
	onFocusFirst: () => void
	onFocusLast: () => void

	onActivateSession: (session: TableSession) => void
	onActivateDraft: (session: TableSession) => void
	onArchive: (session: TableSession) => void
}

export function useTaskDetailSessionsHotkeys({
	sessions,
	scopes,
	enabled = true,
	onFocusNext,
	onFocusPrevious,
	onFocusFirst,
	onFocusLast,
	onActivateSession,
	onActivateDraft,
	onArchive,
}: UseTaskDetailSessionsHotkeysOptions) {
	const hasFocus = useFocusStore((state) => state.focusedSessionId !== null)
	const getFocusedSession = () => {
		const focusedSessionId = useFocusStore.getState().focusedSessionId
		return sessions.find((session) => session.id === focusedSessionId) ?? null
	}

	useAppHotkeys(
		'j, ArrowDown',
		() => onFocusNext(),
		{
			scopes,
			area: 'MAIN',
			enabled,
			enableOnFormTags: false,
		},
		[onFocusNext],
	)

	useAppHotkeys(
		'k, ArrowUp',
		() => onFocusPrevious(),
		{
			scopes,
			area: 'MAIN',
			enabled,
			enableOnFormTags: false,
		},
		[onFocusPrevious],
	)

	useAppHotkeys(
		'g>g',
		() => onFocusFirst(),
		{
			scopes,
			area: 'MAIN',
			enabled,
			enableOnFormTags: false,
			preventDefault: true,
		},
		[onFocusFirst],
	)

	useAppHotkeys(
		'shift+g',
		() => onFocusLast(),
		{
			scopes,
			area: 'MAIN',
			enabled,
			enableOnFormTags: false,
			preventDefault: true,
		},
		[onFocusLast],
	)

	useAppHotkeys(
		'enter',
		() => {
			const focusedSession = getFocusedSession()
			if (focusedSession) {
				if (focusedSession.status === 'draft') {
					onActivateDraft(focusedSession)
				} else {
					onActivateSession(focusedSession)
				}
			}
		},
		{
			scopes,
			area: 'MAIN',
			enabled: enabled && hasFocus,
		},
		[sessions, onActivateSession, onActivateDraft],
	)

	useArchiveHotkey(
		() => {
			const focusedSession = getFocusedSession()
			if (focusedSession) {
				onArchive(focusedSession)
			}
		},
		{
			scopes,
			area: 'MAIN',
			enabled: enabled && hasFocus,
			enableOnFormTags: false,
			preventDefault: true,
		},
		[sessions, onArchive],
	)
}
