import { invoke } from '@tauri-apps/api/core'

import { logger } from '@/lib/logger'
import { isTauri } from '@/lib/utils'

export async function applyZoomLevel(value: number): Promise<void> {
	if (!isTauri()) {
		return
	}

	try {
		await invoke('plugin:webview|set_webview_zoom', { value })
	} catch (error) {
		logger.error('Failed to set zoom level', { error, value })
	}
}
