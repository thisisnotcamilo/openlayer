import type { WindowState } from '@openlayer/openlayer-electron-rpc'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

import { logger } from '@/lib/logger'
import { isTauri } from '@/lib/utils'

let debounceTimer: ReturnType<typeof setTimeout> | null = null
const unlisteners: Array<() => void> = []

async function saveCurrentState(): Promise<void> {
	if (!isTauri()) return

	try {
		const appWindow = getCurrentWindow()

		const size = await appWindow.innerSize()
		const position = await appWindow.outerPosition()
		const isMaximized = await appWindow.isMaximized()

		const state: WindowState = {
			width: size.width,
			height: size.height,
			x: position.x,
			y: position.y,
			maximized: isMaximized,
		}

		await invoke('save_window_state', { state })
	} catch (error) {
		logger.error('Failed to save window state', { error })
	}
}

function debounceSaveState(): void {
	if (debounceTimer) {
		clearTimeout(debounceTimer)
	}

	debounceTimer = setTimeout(() => {
		void saveCurrentState()
	}, 500)
}

export async function initWindowStateListeners(): Promise<void> {
	if (!isTauri()) return

	try {
		const appWindow = getCurrentWindow()

		const unlistenResize = await appWindow.onResized(() => {
			debounceSaveState()
		})
		unlisteners.push(unlistenResize)

		const unlistenMove = await appWindow.onMoved(() => {
			debounceSaveState()
		})
		unlisteners.push(unlistenMove)

		logger.debug('Window state listeners initialized')
	} catch (error) {
		logger.error('Failed to initialize window state listeners', { error })
	}
}

export function cleanupWindowStateListeners(): void {
	if (debounceTimer) {
		clearTimeout(debounceTimer)
		debounceTimer = null
	}

	for (const unlisten of unlisteners) {
		unlisten()
	}
	unlisteners.length = 0
}
