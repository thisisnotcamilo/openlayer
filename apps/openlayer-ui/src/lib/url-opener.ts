import { openExternalUrl } from '@/integrations/desktop/external-url'
import { logger } from '@/lib/logger'
import { isTauri } from '@/lib/utils'

export async function openExternal(url: string): Promise<void> {
	try {
		await openExternalUrl(url)
	} catch (error) {
		logger.error('[url-opener] Failed to open URL:', error)
		throw error
	}
}

/** Sends the user to a provider's install or consent page without navigating the desktop webview away from the app. */
export function openIntegrationUrl(url: string): void {
	if (isTauri()) void openExternal(url)
	else window.location.assign(url)
}
