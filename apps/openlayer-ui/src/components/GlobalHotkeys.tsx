import { useNavigate, useRouter } from '@tanstack/react-router'

import { useHorizontalTabs } from '@/components/horizontal-tabs/HorizontalTabsProvider'
import {
	focusRightPaneSurface,
	focusMainAndReleaseSpatialDomFocus,
	moveKeyboardFocusLeft,
	moveKeyboardFocusRight,
} from '@/components/keyboard-focus-transfer'
import { getRightPaneController } from '@/components/right-pane-controller'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { useAppHotkeys } from '@/hooks/hotkeys/useAppHotkeys'
import { useArtifactViewerStore } from '@/hooks/stores/artifactViewerStore'
import { useFocusStore } from '@/hooks/stores/focusStore'
import { useHotkeyHelpStore } from '@/hooks/stores/hotkeyHelpStore'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useSidebarStore } from '@/hooks/stores/sidebarStore'
import { useFocusSidebarFromRoute } from '@/hooks/useFocusSidebarFromRoute'
import { hotkeysCatalog } from '@/hotkeysCatalog'
import { DEFAULT_ZOOM_LEVEL, MAX_ZOOM_LEVEL, MIN_ZOOM_LEVEL, ZOOM_STEP } from '@/integrations/desktop/zoom'
import { navigateToSettings } from '@/lib/settings-navigation'
import { isTauri } from '@/lib/utils'

function rightPaneAvailable(): boolean {
	const viewer = useArtifactViewerStore.getState()
	return (
		getRightPaneController() !== null ||
		viewer.isSidebarViewerMounted ||
		viewer.isFullscreen ||
		viewer.isFullscreenModalOpen
	)
}

export function GlobalHotkeys() {
	const inDesktop = isTauri()
	const isHotkeyHelpOpen = useHotkeyHelpStore((state) => state.isOpen)
	const navigate = useNavigate()
	const router = useRouter()
	const { isAvailable: horizontalTabsAvailable, selectAdjacentTab } = useHorizontalTabs()

	const focusSidebarFromRoute = useFocusSidebarFromRoute()

	useAppHotkeys(
		hotkeysCatalog.global.shortcuts.hotkeyHelp.reactHotkeys,
		(e) => {
			e.preventDefault()
			useHotkeyHelpStore.getState().open()
		},
		{
			enableOnFormTags: false,
			enableOnContentEditable: false,
			preventDefault: true,
			useKey: true,
		},
	)

	useAppHotkeys(
		hotkeysCatalog.global.shortcuts.tasksView.reactHotkeys,
		(e) => {
			e.preventDefault()
			navigate({ to: '/sessions', search: { tab: 'tasks' } })
		},
		{
			enabled: !isHotkeyHelpOpen,
			enableOnFormTags: false,
			enableOnContentEditable: false,
			preventDefault: true,
		},
	)

	useAppHotkeys(
		hotkeysCatalog.global.shortcuts.settings.reactHotkeys,
		(e) => {
			e.preventDefault()
			navigateToSettings(navigate)
		},
		{
			enabled: !isHotkeyHelpOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
		},
	)

	useAppHotkeys(
		'meta+[',
		(e) => {
			e.preventDefault()
			router.history.back()
		},
		{
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
			useKey: true,
		},
	)

	useAppHotkeys(
		'meta+]',
		(e) => {
			e.preventDefault()
			router.history.forward()
		},
		{
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
			useKey: true,
		},
	)

	useAppHotkeys(
		hotkeysCatalog.global.shortcuts.previousHorizontalTab.reactHotkeys,
		(e) => {
			e.preventDefault()
			selectAdjacentTab(-1)
		},
		{
			enabled: horizontalTabsAvailable && !isHotkeyHelpOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
			useKey: true,
		},
	)

	useAppHotkeys(
		hotkeysCatalog.global.shortcuts.nextHorizontalTab.reactHotkeys,
		(e) => {
			e.preventDefault()
			selectAdjacentTab(1)
		},
		{
			enabled: horizontalTabsAvailable && !isHotkeyHelpOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
			useKey: true,
		},
	)

	useAppHotkeys(
		hotkeysCatalog.global.shortcuts.toggleSidebar.reactHotkeys,
		(e) => {
			e.preventDefault()
			const { sidebarCollapsed, setSidebarCollapsed } = useSidebarStore.getState()
			if (sidebarCollapsed) {
				setSidebarCollapsed(false)
				focusSidebarFromRoute()
			} else {
				setSidebarCollapsed(true)
				focusMainAndReleaseSpatialDomFocus()
			}
		},
		{
			scopes: [
				HOTKEY_SCOPES.ROOT,
				HOTKEY_SCOPES.SESSIONS_LIST,
				HOTKEY_SCOPES.SESSION_DETAIL,
				HOTKEY_SCOPES.TASK_DETAIL,
				HOTKEY_SCOPES.DRAFT_LAUNCHER,
			],
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
		},
	)

	// Prevent escape key from exiting fullscreen mode
	// This is particularly important on macOS where ESC exits fullscreen by default
	useAppHotkeys('escape', () => {}, {
		enableOnFormTags: true,
		preventDefault: true,
	})

	useAppHotkeys(
		hotkeysCatalog.desktopApp.shortcuts.zoomIn.reactHotkeys,
		(e) => {
			e.preventDefault()
			const { zoomLevel, setZoomLevel } = useSettingsStore.getState()
			setZoomLevel(Math.round(Math.min(zoomLevel + ZOOM_STEP, MAX_ZOOM_LEVEL) * 100) / 100)
		},
		{
			enabled: inDesktop && !isHotkeyHelpOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
		},
	)

	useAppHotkeys(
		hotkeysCatalog.desktopApp.shortcuts.zoomOut.reactHotkeys,
		(e) => {
			e.preventDefault()
			const { zoomLevel, setZoomLevel } = useSettingsStore.getState()
			setZoomLevel(Math.round(Math.max(zoomLevel - ZOOM_STEP, MIN_ZOOM_LEVEL) * 100) / 100)
		},
		{
			enabled: inDesktop && !isHotkeyHelpOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
		},
	)

	useAppHotkeys(
		hotkeysCatalog.desktopApp.shortcuts.resetZoom.reactHotkeys,
		(e) => {
			e.preventDefault()
			useSettingsStore.getState().setZoomLevel(DEFAULT_ZOOM_LEVEL)
		},
		{
			enabled: inDesktop && !isHotkeyHelpOpen,
			enableOnFormTags: true,
			enableOnContentEditable: true,
			preventDefault: true,
		},
	)

	useAppHotkeys(
		'shift+h',
		(e) => {
			e.preventDefault()
			moveKeyboardFocusLeft(rightPaneAvailable())
			if (useFocusStore.getState().focusedArea === 'LEFT_NAV') {
				const { sidebarCollapsed, setSidebarCollapsed } = useSidebarStore.getState()
				if (sidebarCollapsed) setSidebarCollapsed(false)
				focusSidebarFromRoute()
			}
		},
		{
			scopes: [
				HOTKEY_SCOPES.ROOT,
				HOTKEY_SCOPES.SESSIONS_LIST,
				HOTKEY_SCOPES.SESSION_DETAIL,
				HOTKEY_SCOPES.TASK_DETAIL,
				HOTKEY_SCOPES.DRAFT_LAUNCHER,
				HOTKEY_SCOPES.ARTIFACT_PANEL,
				HOTKEY_SCOPES.ARTIFACT_FULLSCREEN,
				HOTKEY_SCOPES.ARTIFACT_V2_PANEL_REVIEW,
				HOTKEY_SCOPES.ARTIFACT_V2_FULLSCREEN_REVIEW,
			],
			enableOnFormTags: false,
		},
	)

	useAppHotkeys(
		'shift+l',
		(e) => {
			e.preventDefault()
			if (useFocusStore.getState().focusedArea === 'MAIN') getRightPaneController()?.expand()
			moveKeyboardFocusRight(rightPaneAvailable())
			if (useFocusStore.getState().focusedArea === 'RIGHT_PANE') {
				requestAnimationFrame(() => focusRightPaneSurface())
			}
		},
		{
			scopes: [
				HOTKEY_SCOPES.ROOT,
				HOTKEY_SCOPES.SESSIONS_LIST,
				HOTKEY_SCOPES.SESSION_DETAIL,
				HOTKEY_SCOPES.TASK_DETAIL,
				HOTKEY_SCOPES.DRAFT_LAUNCHER,
				HOTKEY_SCOPES.ARTIFACT_PANEL,
				HOTKEY_SCOPES.ARTIFACT_FULLSCREEN,
				HOTKEY_SCOPES.ARTIFACT_V2_PANEL_REVIEW,
				HOTKEY_SCOPES.ARTIFACT_V2_FULLSCREEN_REVIEW,
			],
			enableOnFormTags: false,
		},
	)

	return null
}
