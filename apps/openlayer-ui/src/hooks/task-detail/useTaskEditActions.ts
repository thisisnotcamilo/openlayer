import { Folder, Pencil } from 'lucide-react'
import { type RefObject, useCallback } from 'react'

import type { TaskSummaryHandle } from '@/components/TaskSummary'
import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { hotkeysCatalog } from '@/hotkeysCatalog'

export function useTaskEditActions({
	canEditTask,
	canRenameTask,
	taskSummaryRef,
}: {
	canEditTask: boolean
	canRenameTask: boolean
	taskSummaryRef: RefObject<TaskSummaryHandle | null>
}): void {
	const handleRenameTask = useCallback(() => {
		taskSummaryRef.current?.startEditName()
	}, [taskSummaryRef])

	const handleEditWorkingDirectory = useCallback(() => {
		taskSummaryRef.current?.startEditDirectory()
	}, [taskSummaryRef])

	useCommandPaletteAction({
		id: 'rename-task',
		label: 'Rename Task',
		icon: Pencil,
		shortcut: hotkeysCatalog.taskDetail.shortcuts.rename.display,
		enabled: canRenameTask,
		onSelect: handleRenameTask,
	})

	useCommandPaletteAction({
		id: 'edit-working-directory',
		label: 'Edit Working Directory',
		icon: Folder,
		shortcut: hotkeysCatalog.taskDetail.shortcuts.editDirectory.display,
		enabled: canEditTask,
		onSelect: handleEditWorkingDirectory,
	})
}
