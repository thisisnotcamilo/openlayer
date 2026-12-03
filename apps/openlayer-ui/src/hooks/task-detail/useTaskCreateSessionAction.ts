import { Plus } from 'lucide-react'

import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { hotkeysCatalog } from '@/hotkeysCatalog'

export function useTaskCreateSessionAction({
	canCreateSession,
	onCreateSession,
}: {
	canCreateSession: boolean
	onCreateSession: () => void
}): void {
	useCommandPaletteAction({
		id: 'create-session-in-task',
		label: 'Create Session in Task',
		icon: Plus,
		shortcut: hotkeysCatalog.taskDetail.shortcuts.createSession.display,
		enabled: canCreateSession,
		onSelect: onCreateSession,
	})
}
