import { isPreviewableFile, isRenderedArtifactFile } from '@openlayer/ui/lib/file-types'
import { useQuery } from '@tanstack/react-query'
import { useLocalStorage } from '@uidotdev/usehooks'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { PanelImperativeHandle } from 'react-resizable-panels'

import { createArtifactActions } from '@/actions/artifacts'
import { useSync, useSyncInternal } from '@/components/providers/SyncProvider'
import type { SidebarTab } from '@/components/sidebar-widget/sidebar-tabs'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { useAppHotkeys } from '@/hooks/hotkeys/useAppHotkeys'
import {
	artifactDownloadUrlQueryOptions,
	DOWNLOAD_URL_STALE_TIME_MS,
} from '@/hooks/live-queries/artifact-download-url-query'
import { useArtifactContent } from '@/hooks/live-queries/useArtifactContent'
import { useArtifactDownloadUrls } from '@/hooks/live-queries/useArtifactDownloadUrls'
import { useDeletedTaskArtifacts, useTaskArtifacts } from '@/hooks/live-queries/useTaskArtifacts'
import { useTaskArtifactsPrefetch } from '@/hooks/live-queries/useTaskArtifactsPrefetch'
import { useArtifactViewerStore } from '@/hooks/stores/artifactViewerStore'
import {
	isValidRightSidebarSizePercent,
	type RightSidebarMode,
	useRightSidebarSizeStore,
} from '@/hooks/stores/rightSidebarSizeStore'
import { useMountEffect } from '@/hooks/useMountEffect'
import { TASK_DETAIL_SELECTED_ARTIFACT_KEY_PREFIX, TASK_DETAIL_SIDEBAR_TAB_KEY_PREFIX } from '@/lib/preferences'
import { useOpenlayerApi } from '@/orpc/client'
import { getArtifactDocumentType } from '@/utils/artifact-document-type'

type ResizableLayout = Record<string, number>

export function useTaskArtifactPanel({
	taskId,
	userId,
	searchArtifactId,
	hasWorkflowGraph,
	editingSessionId,
}: {
	taskId: string
	userId: string | undefined
	searchArtifactId: string | undefined
	hasWorkflowGraph: boolean
	editingSessionId: string | null
}) {
	const { artifactsMetadataCollection } = useSync()
	const { confirmTx } = useSyncInternal()
	const { client, queryClient: api } = useOpenlayerApi()
	const artifactActions = useMemo(
		() =>
			createArtifactActions(
				artifactsMetadataCollection,
				{ artifacts: client.artifacts },
				confirmTx.artifactsMetadata,
			),
		[artifactsMetadataCollection, client.artifacts, confirmTx.artifactsMetadata],
	)

	const artifacts = useTaskArtifacts(taskId)
	const deletedArtifacts = useDeletedTaskArtifacts(taskId)

	// Task-level artifacts have no per-session event classification; the flat list
	// (segmentByReadWriteEdit=false) hides category headers, so 'unreferenced' never shows.
	const sidebarArtifacts = useMemo(
		() =>
			artifacts.map((a) => ({
				id: a.id,
				path: a.task_slug ? `.openlayer/tasks/${a.task_slug}/${a.file_name}` : a.file_name,
				categories: ['unreferenced' as const],
				resourceOwnerUserId: a.resource_owner_user_id,
				shareKey: a.share_key,
				shareEnabled: a.share_enabled,
				storageType: null,
				frontmatterType: getArtifactDocumentType(a.frontmatter),
			})),
		[artifacts],
	)
	useTaskArtifactsPrefetch(taskId)

	useArtifactDownloadUrls(taskId)

	const currentRightSidebarSizePercent = useRightSidebarSizeStore((s) => s.currentSizePercent)
	const setCurrentRightSidebarSizeForMode = useRightSidebarSizeStore((s) => s.setCurrentSizeForMode)
	const getRightSidebarSizeForMode = useRightSidebarSizeStore((s) => s.getSizeForMode)

	const sidebarPanelRef = useRef<PanelImperativeHandle | null>(null)
	const isApplyingStoredSidebarSizeRef = useRef(false)

	const [userChosenSidebarTab, setSidebarTab] = useLocalStorage<SidebarTab | null>(
		`${TASK_DETAIL_SIDEBAR_TAB_KEY_PREFIX}${taskId}`,
		null,
	)
	const [hasUserChosenSidebarTab, setHasUserChosenSidebarTab] = useState(false)

	const sidebarTab: SidebarTab =
		userChosenSidebarTab ??
		(hasWorkflowGraph ? 'graph' : sidebarArtifacts.length > 0 ? 'artifacts' : 'auto-advance')

	const [savedArtifactId, setSavedArtifactId] = useLocalStorage<string | null>(
		`${TASK_DETAIL_SELECTED_ARTIFACT_KEY_PREFIX}${taskId}`,
		null,
	)
	const {
		selectedArtifactId,
		setSelectedArtifactId,
		clearSelection,
		isFullscreen,
		openFullscreen,
		closeFullscreen,
		toggleFullscreen,
		isFullscreenModalOpen,
		openFullscreenModal,
		setFullscreenModalOpen,
		viewMode,
		setViewMode,
	} = useArtifactViewerStore()

	const rightSidebarMode: RightSidebarMode = selectedArtifactId && sidebarTab === 'artifacts' ? 'artifact' : 'normal'
	const initialRightSidebarMode: RightSidebarMode = savedArtifactId ? 'artifact' : 'normal'
	const initialRightSidebarSizePercent =
		currentRightSidebarSizePercent === 0 ? 0 : getRightSidebarSizeForMode(initialRightSidebarMode)
	const isSidebarCollapsed = currentRightSidebarSizePercent === 0
	const rightSidebarDefaultLayout = useMemo<ResizableLayout>(
		() => ({ main: 100 - initialRightSidebarSizePercent, sidebar: initialRightSidebarSizePercent }),
		[initialRightSidebarSizePercent],
	)

	const resizeRightSidebarToMode = useCallback(
		(mode: RightSidebarMode, options?: { skipIfCollapsed?: boolean }) => {
			const panel = sidebarPanelRef.current
			if (!panel) return
			if (options?.skipIfCollapsed && panel.isCollapsed()) return
			const size = getRightSidebarSizeForMode(mode)

			const applyResize = () => {
				const currentPanel = sidebarPanelRef.current
				if (!currentPanel) return
				if (currentPanel.isCollapsed()) currentPanel.expand()
				currentPanel.resize(`${size}%`)
			}

			isApplyingStoredSidebarSizeRef.current = true
			setCurrentRightSidebarSizeForMode(mode, size)
			applyResize()
			requestAnimationFrame(() => {
				applyResize()
				requestAnimationFrame(() => {
					isApplyingStoredSidebarSizeRef.current = false
				})
			})
		},
		[getRightSidebarSizeForMode, setCurrentRightSidebarSizeForMode],
	)

	const handleRightSidebarResize = useCallback(
		(sizePercent: number) => {
			if (isApplyingStoredSidebarSizeRef.current) return
			if (sizePercent !== 0 && !isValidRightSidebarSizePercent(sizePercent)) return
			setCurrentRightSidebarSizeForMode(rightSidebarMode, sizePercent)
		},
		[rightSidebarMode, setCurrentRightSidebarSizeForMode],
	)
	const collapseSidebar = useCallback(() => sidebarPanelRef.current?.collapse(), [])
	const expandSidebar = useCallback(
		() => resizeRightSidebarToMode(rightSidebarMode),
		[resizeRightSidebarToMode, rightSidebarMode],
	)

	const { artifact: selectedArtifact } = useArtifactContent(selectedArtifactId)
	const isArtifactOwner = !!selectedArtifact && !!userId && selectedArtifact.resource_owner_user_id === userId

	const { data: selectedArtifactDownloadData } = useQuery({
		...artifactDownloadUrlQueryOptions(api, selectedArtifact),
		enabled: !!selectedArtifactId && selectedArtifact?.storage_type === 's3',
		staleTime: DOWNLOAD_URL_STALE_TIME_MS,
		retry: false,
	})
	const selectedArtifactImageUrl = selectedArtifactDownloadData?.downloadUrl ?? null

	const effectiveViewMode = isRenderedArtifactFile(selectedArtifact?.file_name ?? '') ? viewMode : 'raw'

	useMountEffect(() => {
		if (searchArtifactId) return
		if (savedArtifactId) {
			setSidebarTab('artifacts')
			setSelectedArtifactId(savedArtifactId, { claimFocus: false })
		}
	})

	const handleArtifactClick = useCallback(
		(artifactId: string) => {
			setSidebarTab('artifacts')
			setSelectedArtifactId(artifactId)
			setSavedArtifactId(artifactId)
			resizeRightSidebarToMode('artifact')
		},
		[resizeRightSidebarToMode, setSelectedArtifactId, setSavedArtifactId, setSidebarTab],
	)

	const handleArtifactPanelClose = useCallback(() => {
		clearSelection()
		setSavedArtifactId(null)
		resizeRightSidebarToMode('normal')
	}, [clearSelection, resizeRightSidebarToMode, setSavedArtifactId])

	const handleSidebarTabChange = useCallback(
		(nextTab: SidebarTab) => {
			setHasUserChosenSidebarTab(true)
			setSidebarTab(nextTab)

			const nextMode: RightSidebarMode = selectedArtifactId && nextTab === 'artifacts' ? 'artifact' : 'normal'
			resizeRightSidebarToMode(nextMode, { skipIfCollapsed: true })
		},
		[resizeRightSidebarToMode, selectedArtifactId, setSidebarTab],
	)
	const [pendingScrollCommentId, setPendingScrollCommentId] = useState<string | null>(null)

	// The page keys DeepLinkArtifactApplier by the search params, so re-deep-linking
	// to another comment on the same task remounts it and runs this once.
	const applyDeepLinkArtifact = useCallback(
		(artifactId: string, commentId: string | undefined, fullscreen?: boolean) => {
			handleArtifactClick(artifactId)
			if (commentId) setPendingScrollCommentId(commentId)
			// Opens unconditionally: the artifact content has not loaded at apply time, and
			// the overlay renders every artifact type. Open-only because the applier remounts
			// without `fullscreen` and re-applies; closing here would undo the deep link.
			if (fullscreen) openFullscreen()
		},
		[handleArtifactClick, openFullscreen],
	)

	const handleFullscreen = useCallback(() => {
		if (selectedArtifact && isPreviewableFile(selectedArtifact.file_name ?? '')) openFullscreenModal()
		else toggleFullscreen()
	}, [selectedArtifact, openFullscreenModal, toggleFullscreen])

	useAppHotkeys(
		'f',
		handleFullscreen,
		{
			// The V2 viewer's target boundary shadows the panel/page scopes whenever a block
			// is focused, so without the review scope `f` would fall silent over the document.
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL, HOTKEY_SCOPES.ARTIFACT_V2_PANEL_REVIEW],
			enabled: editingSessionId === null && !!selectedArtifactId,
			preventDefault: true,
			enableOnFormTags: false,
		},
		[selectedArtifactId, editingSessionId, handleFullscreen],
	)

	const handleWorkspaceFocus = useCallback(() => {
		setSidebarTab('workspace')
		resizeRightSidebarToMode('normal')
	}, [resizeRightSidebarToMode, setSidebarTab])

	useAppHotkeys(
		'e',
		() => {
			if (selectedArtifactId && selectedArtifact?.is_deleted) {
				artifactActions.restoreArtifact({ artifactId: selectedArtifactId })
			}
		},
		{
			scopes: [HOTKEY_SCOPES.TASK_DETAIL, HOTKEY_SCOPES.ARTIFACT_PANEL],
			area: 'RIGHT_PANE',
			enabled: !!selectedArtifactId && !!selectedArtifact?.is_deleted && editingSessionId === null,
		},
		[selectedArtifactId, selectedArtifact?.is_deleted, editingSessionId, artifactActions],
	)

	return {
		artifacts,
		deletedArtifacts,
		sidebarArtifacts,
		sidebarTab,
		rightSidebarMode,
		hasUserChosenSidebarTab,
		isSidebarCollapsed,
		sidebarPanelRef,
		rightSidebarDefaultLayout,
		handleRightSidebarResize,
		collapseSidebar,
		expandSidebar,
		selectedArtifactId,
		selectedArtifact,
		selectedArtifactImageUrl,
		isArtifactOwner,
		effectiveViewMode,
		setViewMode,
		isFullscreen,
		closeFullscreen,
		isFullscreenModalOpen,
		setFullscreenModalOpen,
		handleArtifactClick,
		handleArtifactPanelClose,
		handleWorkspaceFocus,
		handleSidebarTabChange,
		applyDeepLinkArtifact,
		pendingScrollCommentId,
		setPendingScrollCommentId,
	}
}
