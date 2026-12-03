import { useNavigate } from '@tanstack/react-router'
import type { RefObject } from 'react'

import { focusMainAndReleaseSpatialDomFocus } from '@/components/keyboard-focus-transfer'
import type { TableSession } from '@/components/session-table/types'
import type { TaskSummaryHandle } from '@/components/TaskSummary'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { useAppHotkeys } from '@/hooks/hotkeys/useAppHotkeys'
import { useArchiveHotkey } from '@/hooks/hotkeys/useArchiveHotkey'
import { FOCUSED_AREAS } from '@/hooks/stores/focus-areas'
import { useFocusStore } from '@/hooks/stores/focusStore'
import { useHoverCardStore } from '@/hooks/stores/hoverCardStore'
import type { useTaskArtifactPanel } from '@/hooks/task-detail/useTaskArtifactPanel'
import type { useTaskSessionsTable } from '@/hooks/task-detail/useTaskSessionsTable'
import { hotkeysCatalog } from '@/hotkeysCatalog'
import { copyTaskDeepLink } from '@/utils/sharing-links'

export function useTaskDetailHotkeys({
	from,
	taskId,
	sessions,
	canEditTask,
	canRenameTask,
	canCreateSession,
	taskSummaryRef,
	sessionsTable,
	artifactPanel,
	onArchiveTask,
}: {
	from: 'archive-tasks' | undefined
	taskId: string
	sessions: TableSession[]
	canEditTask: boolean
	canRenameTask: boolean
	canCreateSession: boolean
	taskSummaryRef: RefObject<TaskSummaryHandle | null>
	sessionsTable: ReturnType<typeof useTaskSessionsTable>
	artifactPanel: ReturnType<typeof useTaskArtifactPanel>
	onArchiveTask: () => void
}) {
	const navigate = useNavigate()
	const { editingSessionId, setEditingSessionId, handleCreateSession, handleStartEditSession } = sessionsTable
	const hasFocusedSession = useFocusStore((state) => state.focusedSessionId !== null)
	const { isFullscreen, closeFullscreen, selectedArtifactId, selectedArtifact, handleArtifactPanelClose } =
		artifactPanel
	const activeCommentHoverCardInfo = useHoverCardStore((s) => s.activeGutterInfo)
	const hideCommentHoverCard = useHoverCardStore((s) => s.hideNow)

	useAppHotkeys(
		'c',
		handleCreateSession,
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: 'MAIN',
			enabled: canCreateSession && editingSessionId === null,
			enableOnFormTags: false,
		},
		[handleCreateSession, canCreateSession, editingSessionId],
	)

	useAppHotkeys(
		't',
		(e) => {
			e.stopPropagation()
			navigate({ to: '/tasks/new' })
		},
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: editingSessionId === null,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[navigate, editingSessionId],
	)

	useAppHotkeys(
		'Escape',
		(e) => {
			if (activeCommentHoverCardInfo) {
				e.preventDefault()
				e.stopPropagation()
				hideCommentHoverCard()
				return
			}

			if (isFullscreen) {
				e.preventDefault()
				closeFullscreen()
				return
			}

			// First outward step from the artifact surface preserves the open pane.
			if (selectedArtifactId && useFocusStore.getState().focusedArea === 'RIGHT_PANE') {
				e.preventDefault()
				e.stopImmediatePropagation()
				focusMainAndReleaseSpatialDomFocus()
				return
			}

			if (selectedArtifactId) {
				e.preventDefault()
				handleArtifactPanelClose()
				return
			}

			if (taskSummaryRef.current?.isEditing) {
				// ESC is handled by TaskSummary component's input onKeyDown
				return
			}

			if (editingSessionId !== null) {
				setEditingSessionId(null)
				return
			}

			if (useFocusStore.getState().focusedSessionId) {
				useFocusStore.getState().setFocusedSessionId(null, 'keyboard')
				return
			}

			if (useFocusStore.getState().focusedArea !== FOCUSED_AREAS.MAIN) {
				focusMainAndReleaseSpatialDomFocus()
				return
			}

			const activeEl = document.activeElement
			const isBodyOrNull = !activeEl || activeEl === document.body

			if (!isBodyOrNull && activeEl instanceof HTMLElement) {
				activeEl.blur()
				focusMainAndReleaseSpatialDomFocus()
				return
			}

			e.preventDefault()
			if (from === 'archive-tasks') {
				window.history.back()
			} else {
				// One return path: Board restores the previously focused card from
				// its in-memory focus store, so no route context is needed.
				navigate({ to: '/sessions', search: { tab: 'tasks' } })
			}
		},
		{
			// ARTIFACT_PANEL replaces TASK_DETAIL as the active scope whenever an artifact
			// is open, so the "close artifact panel" rung needs it.
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: true,
			preventDefault: false,
			enableOnFormTags: true,
		},
		[
			navigate,
			editingSessionId,
			setEditingSessionId,
			from,
			activeCommentHoverCardInfo,
			hideCommentHoverCard,
			isFullscreen,
			closeFullscreen,
			selectedArtifactId,
			handleArtifactPanelClose,
		],
	)

	useArchiveHotkey(
		onArchiveTask,
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: 'MAIN',
			enabled: canEditTask && !hasFocusedSession && editingSessionId === null && !selectedArtifact?.is_deleted,
			enableOnFormTags: false,
		},
		[onArchiveTask, hasFocusedSession, editingSessionId, canEditTask, selectedArtifact?.is_deleted],
	)

	useAppHotkeys(
		'shift+r',
		() => {
			const focusedSessionId = useFocusStore.getState().focusedSessionId
			if (focusedSessionId !== null) {
				const session = sessions.find((s) => s.id === focusedSessionId)
				if (session?.canManage) {
					handleStartEditSession(session)
				}
			} else if (canRenameTask) {
				taskSummaryRef.current?.startEditName()
			}
		},
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: editingSessionId === null,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[sessions, handleStartEditSession, editingSessionId, canRenameTask],
	)

	useAppHotkeys(
		'shift+d',
		() => {
			taskSummaryRef.current?.startEditDirectory()
		},
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: canEditTask && !hasFocusedSession && editingSessionId === null,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[canEditTask, hasFocusedSession, editingSessionId],
	)

	useAppHotkeys(
		hotkeysCatalog.taskDetail.shortcuts.copyPrimaryUrl.reactHotkeys,
		(e) => {
			e.preventDefault()
			void copyTaskDeepLink(taskId)
		},
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: editingSessionId === null,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[taskId, editingSessionId],
	)
}
