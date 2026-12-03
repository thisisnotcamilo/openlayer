import { useHotkeys } from '@humanlayer/react-hotkeys-hook'
import { useLocalStorage } from '@uidotdev/usehooks'
import { FolderOpen, Terminal } from 'lucide-react'
import { useCallback } from 'react'
import { toast } from 'sonner'

import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import type { TaskDetailTask } from '@/hooks/task-detail/useTaskDetailData'
import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { hotkeysCatalog } from '@/hotkeysCatalog'
import { openWorkingDirectoryInEditor } from '@/lib/file-opener'
import { isTauri } from '@/lib/utils'

export function useTaskTerminal({
	taskId,
	task,
	canEditTask,
	isTaskOwner,
	hasUserSettings,
	resolvedWorkingDirectory,
}: {
	taskId: string
	task: TaskDetailTask | undefined
	canEditTask: boolean
	isTaskOwner: boolean
	hasUserSettings: boolean
	resolvedWorkingDirectory: string | null
}) {
	const [isTerminalOpen, setIsTerminalOpen] = useLocalStorage<boolean>(`terminal-open-task-${taskId}`, false)

	const handleToggleTerminal = useCallback(() => {
		if (!resolvedWorkingDirectory) {
			if (!isTaskOwner && !hasUserSettings) {
				toast.error('You need to create a session first to set a working directory')
			}
			return
		}
		setIsTerminalOpen((prev) => !prev)
	}, [resolvedWorkingDirectory, isTaskOwner, hasUserSettings, setIsTerminalOpen])

	useHotkeys(
		'mod+j',
		() => {
			if (!isTauri() || !canEditTask) return
			handleToggleTerminal()
		},
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: !!task && canEditTask,
			preventDefault: true,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[task, canEditTask, handleToggleTerminal],
	)

	useCommandPaletteAction({
		id: 'toggle-terminal',
		label: 'Toggle Terminal',
		icon: Terminal,
		shortcut: hotkeysCatalog.desktopApp.shortcuts.toggleTerminal.display,
		enabled: isTauri() && canEditTask,
		onSelect: useCallback(() => {
			if (!resolvedWorkingDirectory) {
				toast.warning('Set a working directory first')
				return
			}
			setIsTerminalOpen((prev) => !prev)
		}, [resolvedWorkingDirectory, setIsTerminalOpen]),
	})

	useHotkeys(
		'mod+shift+o',
		() => {
			if (!isTauri() || !resolvedWorkingDirectory) return
			openWorkingDirectoryInEditor(resolvedWorkingDirectory)
		},
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: isTauri() && !!resolvedWorkingDirectory,
			preventDefault: true,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[resolvedWorkingDirectory],
	)

	useCommandPaletteAction({
		id: 'open-working-directory-in-editor',
		label: 'Open Working Directory in Editor',
		icon: FolderOpen,
		shortcut: hotkeysCatalog.desktopApp.shortcuts.openEditor.display,
		enabled: isTauri() && Boolean(resolvedWorkingDirectory),
		onSelect: useCallback(() => {
			if (resolvedWorkingDirectory) openWorkingDirectoryInEditor(resolvedWorkingDirectory)
		}, [resolvedWorkingDirectory]),
	})

	return {
		isTerminalOpen,
		setIsTerminalOpen,
		handleToggleTerminal,
	}
}
