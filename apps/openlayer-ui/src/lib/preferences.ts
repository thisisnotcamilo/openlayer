export const EDITOR_OPTIONS = [
	{ value: 'system' as const, label: 'System Default', description: 'Use system default application' },
	{ value: 'cursor' as const, label: 'Cursor', description: 'AI-first code editor' },
	{ value: 'code' as const, label: 'VS Code', description: 'Visual Studio Code' },
	{ value: 'zed' as const, label: 'Zed', description: 'High-performance code editor' },
] as const

export { AGENT_OPTIONS } from '@openlayer/ui/constants/agents'

const LAST_SESSION_WORKING_DIR_KEY_PREFIX = 'openlayer-last-session-working-dir-'
const LAST_TASK_LAUNCHER_WORKING_DIR_KEY_PREFIX = 'openlayer-last-task-launcher-working-dir-'
const LAST_TASK_LAUNCHER_LOCATION_KEY_PREFIX = 'openlayer-last-task-launcher-location-'

export type TaskLauncherLocation = { type: 'directory'; directory: string } | { type: 'project'; projectId: string }

function sessionWorkingDirKey(hostKey: string, taskId: string): string {
	return `${LAST_SESSION_WORKING_DIR_KEY_PREFIX}${hostKey}.${taskId}`
}

export function getLastSessionWorkingDir(hostKey: string, taskId: string): string | null {
	return localStorage.getItem(sessionWorkingDirKey(hostKey, taskId))
}

export function setLastSessionWorkingDir(hostKey: string, taskId: string, dir: string): void {
	localStorage.setItem(sessionWorkingDirKey(hostKey, taskId), dir.trim())
}

export function getLastTaskLauncherWorkingDir(hostKey: string): string | null {
	return localStorage.getItem(`${LAST_TASK_LAUNCHER_WORKING_DIR_KEY_PREFIX}${hostKey}`)
}

export function setLastTaskLauncherWorkingDir(hostKey: string, dir: string): void {
	const directory = dir.trim()
	localStorage.setItem(`${LAST_TASK_LAUNCHER_WORKING_DIR_KEY_PREFIX}${hostKey}`, directory)
	setLastTaskLauncherLocation(hostKey, { type: 'directory', directory })
}

export function getLastTaskLauncherLocation(hostKey: string): TaskLauncherLocation | null {
	const value = localStorage.getItem(`${LAST_TASK_LAUNCHER_LOCATION_KEY_PREFIX}${hostKey}`)
	if (!value) {
		const directory = getLastTaskLauncherWorkingDir(hostKey)
		return directory ? { type: 'directory', directory } : null
	}
	try {
		const parsed: unknown = JSON.parse(value)
		if (
			typeof parsed === 'object' &&
			parsed !== null &&
			((Reflect.get(parsed, 'type') === 'directory' && typeof Reflect.get(parsed, 'directory') === 'string') ||
				(Reflect.get(parsed, 'type') === 'project' && typeof Reflect.get(parsed, 'projectId') === 'string'))
		) {
			return parsed as TaskLauncherLocation
		}
	} catch {
		// Ignore malformed browser storage and fall back to configured defaults.
	}
	return null
}

export function setLastTaskLauncherLocation(hostKey: string, location: TaskLauncherLocation): void {
	localStorage.setItem(`${LAST_TASK_LAUNCHER_LOCATION_KEY_PREFIX}${hostKey}`, JSON.stringify(location))
}

export const DRAFT_LAUNCHER_PERMISSIONS_MODE_KEY = 'openlayer-draft-permissions-mode'

export const USAGE_LIMIT_NOTICE_DISMISSED_KEY = 'openlayer-usage-limit-notice-dismissed'

export const DISMISSED_TIP_TYPES_KEY = 'openlayer-dismissed-tip-types'
export const TIPS_SILENCED_KEY = 'openlayer-tips-silenced'
export const TIP_MODAL_SHOWN_SESSIONS_KEY = 'openlayer-tip-modal-shown-sessions'

export const ITERATE_DIALOG_SILENCED_KEY = 'openlayer-iterate-dialog-silenced'

export const HOTKEYS_GUIDE_SHOWN_KEY = 'openlayer-hotkeys-guide-shown'

export const HOTKEYS_PLAYGROUND_COLLAPSED_KEY = 'openlayer-hotkeys-playground-collapsed'

const ARTIFACT_VIEW_MODE_KEY = 'openlayer-artifact-view-mode'

export const ARTIFACTS_GROUP_BY_TYPE_KEY = 'openlayer-artifacts-group-by-type'

export function migrateArtifactViewMode(): void {
	const currentValue = localStorage.getItem(ARTIFACT_VIEW_MODE_KEY)
	if (currentValue === '"minimal"' || currentValue === 'minimal') {
		localStorage.setItem(ARTIFACT_VIEW_MODE_KEY, '"rendered"')
	}
}

export const LEFT_SIDEBAR_LAYOUT_STORAGE_KEY = 'openlayer-left-sidebar-layout'
export const LEFT_SIDEBAR_PANEL_LAYOUT_KEY = 'openlayer-left-sidebar-panel-layout'

export const RIGHT_SIDEBAR_SIZE_STORAGE_KEY = 'openlayer-right-sidebar-size'

export const SESSION_SIDEBAR_STATE_KEY_PREFIX = 'openlayer-session-sidebar.'

export const TASK_DETAIL_SELECTED_ARTIFACT_KEY_PREFIX = 'openlayer-task-detail-selected-artifact.'
// v3: the tab is now stored only when the user explicitly picks one (default
// is unset/derived), so stale auto-selected values from earlier versions are
// ignored and the data-derived Graph default applies.
export const TASK_DETAIL_SIDEBAR_TAB_KEY_PREFIX = 'openlayer-task-detail-sidebar-tab.v3.'
