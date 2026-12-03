import { APP_ORIGIN } from '@/lib/macros'
import { logger } from '@/logger'

export function getTaskArtifactsUrl(taskId: string): string | undefined {
	if (!APP_ORIGIN) {
		logger.warn('No app origin configured (OPENLAYER_APP_ORIGIN); omitting task artifacts link')
		return undefined
	}
	return `${APP_ORIGIN}/tasks/${taskId}`
}

export function getTaskDeepLinkUrl(taskId: string): string | undefined {
	if (!APP_ORIGIN) {
		logger.warn('No app origin configured (OPENLAYER_APP_ORIGIN); omitting task deep link')
		return undefined
	}
	return `${APP_ORIGIN}/tasks/${taskId}?deep=true`
}
