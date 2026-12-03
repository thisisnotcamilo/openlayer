import { parseSuggestions } from '@openlayer/db/zodschemas/permission-update'
import type { ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import type { RichTextEditorRef } from '@openlayer/ui/components/rich-text-editor'
import { isPreviewableFile } from '@openlayer/ui/lib/file-types'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useCopyToClipboard } from '@uidotdev/usehooks'
import { type Dispatch, type RefObject, type SetStateAction, useCallback } from 'react'
import { toast } from 'sonner'

import { focusMainAndReleaseSpatialDomFocus } from '@/components/keyboard-focus-transfer'
import { useEditableFocus } from '@/hooks/hotkeys/editable-focus'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { useAppHotkeys } from '@/hooks/hotkeys/useAppHotkeys'
import { useArchiveHotkey } from '@/hooks/hotkeys/useArchiveHotkey'
import type { useSessionArchiveAndTask } from '@/hooks/session-detail/useSessionArchiveAndTask'
import type { useSessionArtifactPanel } from '@/hooks/session-detail/useSessionArtifactPanel'
import type { useSessionAutoAdvance } from '@/hooks/session-detail/useSessionAutoAdvance'
import type { SessionDetailSession } from '@/hooks/session-detail/useSessionDetailData'
import type { useSessionHostStatus } from '@/hooks/session-detail/useSessionHostStatus'
import type { useSessionNextStep } from '@/hooks/session-detail/useSessionNextStep'
import type { useSessionPermissionControls } from '@/hooks/session-detail/useSessionPermissionControls'
import type { useSessionSendControls } from '@/hooks/session-detail/useSessionSendControls'
import { useApprovalStore } from '@/hooks/stores/approvalStore'
import { useArtifactViewerStore } from '@/hooks/stores/artifactViewerStore'
import { useDismissedNextStepStore } from '@/hooks/stores/dismissedNextStepStore'
import { FOCUSED_AREAS } from '@/hooks/stores/focus-areas'
import { useFocusStore } from '@/hooks/stores/focusStore'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useApprovalActions } from '@/hooks/useApprovalActions'
import { hotkeysCatalog } from '@/hotkeysCatalog'
import { getContextWarningThreshold } from '@/lib/context-warning'
import { openWorkingDirectoryInEditor } from '@/lib/file-opener'
import { isTauri } from '@/lib/utils'
import { copySessionDeepLink } from '@/utils/sharing-links'

export function useSessionHotkeys({
	session,
	events,
	canResolveApproval,
	canManageSession,
	canSendPrompt,
	isModalOpen,
	isEditorFocused: storedEditorFocused,
	isReadyForInput,
	setFocusedEventId,
	continueEditorRef,
	toggleTaskTerminal,
	setModelSelectorOpen,
	host,
	permissionControls,
	autoAdvance,
	nextStep,
	sendControls,
	artifactPanel,
	archiveTask,
}: {
	session: SessionDetailSession | undefined
	events: ConversationEvent[]
	canResolveApproval: boolean
	canManageSession: boolean
	canSendPrompt: boolean
	isModalOpen: boolean
	isEditorFocused: boolean
	isReadyForInput: boolean
	setFocusedEventId: (id: string, source: 'mouse' | 'keyboard') => void
	continueEditorRef: RefObject<RichTextEditorRef | null>
	toggleTaskTerminal: () => void
	setModelSelectorOpen: Dispatch<SetStateAction<boolean>>
	host: ReturnType<typeof useSessionHostStatus>
	permissionControls: ReturnType<typeof useSessionPermissionControls>
	autoAdvance: ReturnType<typeof useSessionAutoAdvance>
	nextStep: ReturnType<typeof useSessionNextStep>
	sendControls: ReturnType<typeof useSessionSendControls>
	artifactPanel: ReturnType<typeof useSessionArtifactPanel>
	archiveTask: ReturnType<typeof useSessionArchiveAndTask>
}) {
	const editableHasFocus = useEditableFocus()
	const isEditorFocused = storedEditorFocused || editableHasFocus
	const navigate = useNavigate()
	const { from } = useSearch({ from: '/_app/sessions/$sessionId' })
	const [, copyToClipboard] = useCopyToClipboard()
	const { approve, approveWithSuggestions } = useApprovalActions()
	const denyingApproval = useApprovalStore((state) => state.denyingApproval)
	const cancelDeny = useApprovalStore((state) => state.cancelDeny)

	const { isColocated } = host
	const { bypassDialogOpen, handleBypassPermissions, handleAutoAcceptToggle } = permissionControls
	const {
		isAutoAdvanceEnabled,
		autoAdvanceConfig,
		iterateSlashCommand,
		handleAutoAdvanceToggle,
		handleIterateInNewSession,
	} = autoAdvance
	const {
		siblingSessionId,
		handleNavigateToSibling,
		handleRowProceedToNextStep,
		lastNextStepEventId,
		lastNextStepEventInViewport,
		lastNextStepSuggestion,
		scrollToNextStepEvent,
		oldestPendingApprovalEventId,
		oldestPendingApprovalInViewport,
		scrollToPendingApprovalEvent,
	} = nextStep
	const { handleInterrupt } = sendControls
	const { selectedArtifactId, selectedArtifact, handleArtifactPanelClose, toggleFullscreen, openFullscreenModal } =
		artifactPanel
	const { setIsTaskAssignmentOpen, handleToggleArchive } = archiveTask

	// Reads focus via getState(): a subscription would re-render the provider on every j/k,
	// and this only runs inside hotkey handlers.
	const getFocusedPendingApproval = useCallback(() => {
		const focusedEventId = useFocusStore.getState().focusedEventId
		if (focusedEventId == null) return null
		const focusedEvent = events.find((e) => e.id === focusedEventId)
		if (focusedEvent?.approvalStatus === 'pending' && focusedEvent.approvalId) {
			return focusedEvent
		}
		return null
	}, [events])

	const getApprovableSuggestions = useCallback((event: ConversationEvent) => {
		return (parseSuggestions(event.suggestions) ?? []).filter((suggestion) => suggestion.type !== 'setMode')
	}, [])

	useAppHotkeys(
		'a',
		() => {
			const focusedApproval = getFocusedPendingApproval()
			if (focusedApproval?.approvalId) {
				void approve(focusedApproval.approvalId)
				return
			}
			if (!oldestPendingApprovalEventId) return
			if (!oldestPendingApprovalInViewport) {
				scrollToPendingApprovalEvent(oldestPendingApprovalEventId)
				return
			}
			setFocusedEventId(oldestPendingApprovalEventId, 'keyboard')
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: 'MAIN',
			enabled: canResolveApproval && !isModalOpen,
		},
		[
			canResolveApproval,
			getFocusedPendingApproval,
			approve,
			isModalOpen,
			oldestPendingApprovalEventId,
			oldestPendingApprovalInViewport,
			scrollToPendingApprovalEvent,
			setFocusedEventId,
		],
	)

	useAppHotkeys(
		'l',
		() => {
			const focusedApproval = getFocusedPendingApproval()
			if (!focusedApproval?.approvalId) return
			const approvableSuggestions = getApprovableSuggestions(focusedApproval)
			if (approvableSuggestions.length === 0) return
			void approveWithSuggestions(focusedApproval.approvalId, approvableSuggestions)
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: 'MAIN',
			enabled: canResolveApproval && !isModalOpen,
		},
		[canResolveApproval, getApprovableSuggestions, getFocusedPendingApproval, approveWithSuggestions, isModalOpen],
	)

	useAppHotkeys(
		'd',
		() => {
			const focusedApproval = getFocusedPendingApproval()
			if (focusedApproval?.approvalId) {
				useApprovalStore.getState().startDeny(focusedApproval.approvalId, focusedApproval.toolName || 'Unknown')
				return
			}
			if (!oldestPendingApprovalEventId) return
			if (session?.status === 'needs_approval') {
				if (!oldestPendingApprovalInViewport) {
					scrollToPendingApprovalEvent(oldestPendingApprovalEventId)
				} else {
					setFocusedEventId(oldestPendingApprovalEventId, 'keyboard')
				}
				return
			}
			const oldest = events.find((e) => e.id === oldestPendingApprovalEventId)
			if (oldest?.approvalId) {
				useApprovalStore.getState().startDeny(oldest.approvalId, oldest.toolName || 'Unknown')
			}
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: 'MAIN',
			enabled: canResolveApproval && !isModalOpen,
		},
		[
			canResolveApproval,
			getFocusedPendingApproval,
			isModalOpen,
			events,
			oldestPendingApprovalEventId,
			oldestPendingApprovalInViewport,
			scrollToPendingApprovalEvent,
			setFocusedEventId,
			session?.status,
		],
	)

	useAppHotkeys(
		'y',
		() => {
			const focusedEventId = useFocusStore.getState().focusedEventId
			if (focusedEventId == null) return
			const event = events.find((e) => e.id === focusedEventId)
			if (!event) return

			if (event.eventType === 'message' && (event.role === 'user' || event.role === 'assistant')) {
				if (event.content) {
					void copyToClipboard(event.content)
					toast.success('Copied to clipboard')
				}
				return
			}

			if (event.eventType === 'tool_call' && event.toolName === 'Bash') {
				try {
					const toolInput = JSON.parse(event.toolInputJson || '{}') as { command?: string }
					if (toolInput.command) {
						void copyToClipboard(toolInput.command)
						toast.success('Copied command to clipboard')
					}
				} catch {
					toast.error('Could not copy command')
				}
				return
			}

			toast.warning('Cannot copy this content')
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: !isModalOpen && !isEditorFocused,
		},
		[events, copyToClipboard, isModalOpen, isEditorFocused],
	)

	useAppHotkeys(
		'Escape',
		() => {
			if (denyingApproval && isEditorFocused) {
				continueEditorRef.current?.blur()
				return
			}

			if (denyingApproval) {
				cancelDeny()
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

			if (from === 'archive-sessions') {
				navigate({ to: '/archive/sessions' })
			} else if (session?.task_id) {
				if (from === 'archive-tasks') window.history.back()
				else navigate({ to: '/tasks/$taskId', params: { taskId: session.task_id } })
			} else {
				navigate({ to: '/sessions', search: { tab: 'sessions' } })
			}
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: !isModalOpen,
			enableOnFormTags: true,
		},
		[denyingApproval, cancelDeny, isModalOpen, isEditorFocused, from, navigate, session?.task_id],
	)

	useAppHotkeys(
		'alt+y',
		(e) => {
			e.preventDefault()
			handleBypassPermissions()
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: canSendPrompt && !isModalOpen && !bypassDialogOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[canSendPrompt, handleBypassPermissions, isModalOpen, bypassDialogOpen],
	)

	useAppHotkeys(
		'alt+a',
		(e) => {
			e.preventDefault()
			handleAutoAcceptToggle()
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: canSendPrompt && !isModalOpen && !bypassDialogOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[canSendPrompt, handleAutoAcceptToggle, isModalOpen, bypassDialogOpen],
	)

	useAppHotkeys(
		'alt+shift+a',
		(e) => {
			e.preventDefault()
			handleAutoAdvanceToggle()
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: canManageSession && autoAdvanceConfig.show && !isModalOpen && !bypassDialogOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[canManageSession, handleAutoAdvanceToggle, autoAdvanceConfig.show, isModalOpen, bypassDialogOpen],
	)

	useArchiveHotkey(
		() => {
			handleToggleArchive()
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: 'MAIN',
			enabled: canManageSession && !isModalOpen && !isEditorFocused,
		},
		[canManageSession, handleToggleArchive, isModalOpen, isEditorFocused],
	)

	useAppHotkeys(
		'c',
		() => {
			navigate({
				to: '/sessions/draft',
				search: session?.task_id ? { taskId: session.task_id } : undefined,
			})
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: 'MAIN',
			enabled: !isModalOpen,
			enableOnFormTags: false,
		},
		[navigate, isModalOpen, session?.task_id],
	)

	useAppHotkeys(
		't',
		(e) => {
			e.stopPropagation()
			navigate({ to: '/tasks/new' })
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: !isModalOpen && !isEditorFocused && !denyingApproval,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[navigate, isModalOpen, isEditorFocused, denyingApproval],
	)

	useAppHotkeys(
		'shift+t',
		(e) => {
			e.preventDefault()
			setIsTaskAssignmentOpen(true)
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: canManageSession && !isModalOpen && Boolean(session),
			enableOnFormTags: false,
		},
		[canManageSession, isModalOpen, session],
	)

	useAppHotkeys(
		'enter',
		(e) => {
			if (useFocusStore.getState().focusedArea === FOCUSED_AREAS.RIGHT_PANE) {
				queueMicrotask(() => {
					const originatedInFileTree = e
						.composedPath()
						.some((target) => target instanceof HTMLElement && target.tagName === 'FILE-TREE-CONTAINER')
					if (
						e.defaultPrevented ||
						originatedInFileTree ||
						useArtifactViewerStore.getState().selectedArtifactId
					)
						return
					e.preventDefault()
					focusMainAndReleaseSpatialDomFocus(e.view?.document ?? document)
					continueEditorRef.current?.focus()
				})
				return
			}
			e.preventDefault()
			continueEditorRef.current?.focus()
		},
		{
			enabled: canSendPrompt && !isEditorFocused && !isModalOpen,
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: [FOCUSED_AREAS.MAIN, FOCUSED_AREAS.RIGHT_PANE],
			enableOnContentEditable: false,
			enableOnFormTags: false,
		},
		[canSendPrompt, isEditorFocused, isModalOpen],
	)

	useAppHotkeys(
		'shift+m',
		(e) => {
			e.preventDefault()
			setModelSelectorOpen((prev) => !prev)
		},
		{
			enabled: canSendPrompt && isReadyForInput && !isModalOpen,
			enableOnFormTags: false,
			enableOnContentEditable: false,
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
		},
		[canSendPrompt, isReadyForInput, isModalOpen],
	)

	useAppHotkeys(
		hotkeysCatalog.sessionDetail.shortcuts.copyPrimaryUrl.reactHotkeys,
		(e) => {
			e.preventDefault()
			if (session?.id) void copySessionDeepLink(session.id)
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: Boolean(session?.id) && !isModalOpen,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[session?.id, isModalOpen],
	)

	useAppHotkeys(
		hotkeysCatalog.sessionDetail.shortcuts.attachFile.reactHotkeys,
		(e) => {
			e.preventDefault()
			const fileInput = document.querySelector('input[type="file"][multiple]') as HTMLInputElement | null
			fileInput?.click()
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: canSendPrompt && !isModalOpen,
			preventDefault: true,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[canSendPrompt, isModalOpen],
	)

	useAppHotkeys(
		hotkeysCatalog.sessionDetail.shortcuts.toggleDiff.reactHotkeys,
		(e) => {
			e.preventDefault()
			const settings = useSettingsStore.getState()
			settings.setDiffStyle(settings.diffStyle === 'split' ? 'unified' : 'split')
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: !isModalOpen && !isEditorFocused,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[isModalOpen, isEditorFocused],
	)

	useAppHotkeys(
		'mod+shift+o',
		() => {
			if (isTauri() && isColocated && session?.working_directory) {
				openWorkingDirectoryInEditor(session.working_directory)
			}
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: isTauri() && isColocated && !!session?.working_directory,
			preventDefault: true,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[session?.working_directory, isColocated],
	)

	useAppHotkeys(
		'ctrl+c, ctrl+x',
		(e) => {
			e.preventDefault()
			const isRunning = session?.status === 'running'
			const isNeedsApproval = session?.status === 'needs_approval'
			const isTransitional = ['launching', 'interrupt_requested', 'waiting_for_agent', 'resuming'].includes(
				session?.status ?? '',
			)

			if (isRunning || isNeedsApproval) {
				void handleInterrupt()
			} else if (isTransitional) {
				toast.warning("Session can't be interrupted yet", {
					description: 'The session is starting or stopping. Try again in a moment.',
				})
			} else {
				toast.warning('Could not interrupt session', {
					description: 'Only running sessions can be interrupted.',
				})
			}
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: canSendPrompt && !isModalOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[canSendPrompt, session?.status, handleInterrupt, isModalOpen],
	)

	// Dismiss state only hides the floating indicator; the hotkey and inline next-step
	// button stay usable after dismissal.
	useAppHotkeys(
		'mod+shift+enter',
		(e) => {
			e.preventDefault()
			if (siblingSessionId) {
				handleNavigateToSibling()
				return
			}
			if (!lastNextStepEventId || !lastNextStepSuggestion) return

			if (lastNextStepEventInViewport) {
				handleRowProceedToNextStep(lastNextStepEventId, lastNextStepSuggestion)
				useDismissedNextStepStore.getState().dismiss(lastNextStepEventId)
			} else {
				scrollToNextStepEvent(lastNextStepEventId)
			}
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: canSendPrompt && !isModalOpen && !isAutoAdvanceEnabled,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[
			canSendPrompt,
			handleRowProceedToNextStep,
			siblingSessionId,
			handleNavigateToSibling,
			isModalOpen,
			isAutoAdvanceEnabled,
			lastNextStepEventId,
			lastNextStepEventInViewport,
			lastNextStepSuggestion,
			scrollToNextStepEvent,
		],
	)

	useAppHotkeys(
		'alt+enter',
		(e) => {
			e.preventDefault()
			handleIterateInNewSession()
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled:
				!!iterateSlashCommand &&
				session?.context_window_tokens != null &&
				session.context_window_tokens >= getContextWarningThreshold(session?.provider, session?.model) &&
				session?.status !== 'running' &&
				!['launching', 'interrupt_requested', 'waiting_for_agent', 'resuming'].includes(session?.status ?? ''),
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[
			iterateSlashCommand,
			session?.context_window_tokens,
			session?.provider,
			session?.model,
			session?.status,
			handleIterateInNewSession,
		],
	)

	// Includes the panel review scope for the same reason as `f` below; the sidebar cycle
	// registration yields to these whenever an artifact is selected.
	useAppHotkeys(
		's',
		() => handleArtifactPanelClose(),
		{
			preventDefault: true,
			scopes: [
				HOTKEY_SCOPES.SESSION_DETAIL,
				HOTKEY_SCOPES.ARTIFACT_PANEL,
				HOTKEY_SCOPES.ARTIFACT_V2_PANEL_REVIEW,
			],
			enabled: !!selectedArtifactId && !isModalOpen,
		},
		[handleArtifactPanelClose, selectedArtifactId, isModalOpen],
	)
	useAppHotkeys(
		'shift+s',
		() => handleArtifactPanelClose(),
		{
			preventDefault: true,
			scopes: [
				HOTKEY_SCOPES.SESSION_DETAIL,
				HOTKEY_SCOPES.ARTIFACT_PANEL,
				HOTKEY_SCOPES.ARTIFACT_V2_PANEL_REVIEW,
			],
			enabled: !!selectedArtifactId && !isModalOpen,
		},
		[handleArtifactPanelClose, selectedArtifactId, isModalOpen],
	)

	useAppHotkeys(
		'f',
		(event) => {
			event.stopPropagation()
			if (selectedArtifact && isPreviewableFile(selectedArtifact.file_name ?? '')) openFullscreenModal()
			else toggleFullscreen()
		},
		{
			preventDefault: true,
			// Include the panel review scope: the V2 viewer's target boundary shadows the
			// panel/page scopes whenever a block is hover- or keyboard-focused (the
			// instant-verdict target). Without the review scope here, `f` would fall
			// silent almost any time the pointer sits over the document.
			scopes: [
				HOTKEY_SCOPES.SESSION_DETAIL,
				HOTKEY_SCOPES.ARTIFACT_PANEL,
				HOTKEY_SCOPES.ARTIFACT_V2_PANEL_REVIEW,
			],
			enabled: !!selectedArtifactId && !isModalOpen,
		},
		[selectedArtifactId, selectedArtifact, isModalOpen, openFullscreenModal, toggleFullscreen],
	)

	useAppHotkeys(
		'mod+j',
		() => {
			if (isTauri() && isColocated && canManageSession) {
				toggleTaskTerminal()
			}
		},
		{
			scopes: [HOTKEY_SCOPES.SESSION_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			enabled: !!session && canManageSession,
			preventDefault: true,
			enableOnFormTags: true,
			enableOnContentEditable: true,
		},
		[session, canManageSession, isColocated],
	)
}
