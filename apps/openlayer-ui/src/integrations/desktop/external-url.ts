import { openUrl } from '@tauri-apps/plugin-opener'

import { isTauri } from '@/lib/utils'

export async function openExternalUrl(url: string): Promise<void> {
	if (isTauri()) return openUrl(url)
	window.open(url, '_blank', 'noopener,noreferrer')
}
