import { FolderArchive } from 'lucide-react'

import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { useKeybindingDisplays } from '@/hooks/useKeybindingDisplays'

export function useTaskArchiveAction({
	canEditTask,
	onArchiveTask,
}: {
	canEditTask: boolean
	onArchiveTask: () => void
}): void {
	const keybindingDisplays = useKeybindingDisplays()
	useCommandPaletteAction({
		id: 'archive-task',
		label: 'Archive Task',
		icon: FolderArchive,
		shortcut: keybindingDisplays.archive,
		enabled: canEditTask,
		onSelect: onArchiveTask,
	})
}
