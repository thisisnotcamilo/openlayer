import type { SessionChangeMessage } from '@/collections/types'
export function isModelChangeEvent(change: SessionChangeMessage, sessionId: string): boolean {
	return (
		change.type === 'update' && change.value.id === sessionId && change.previousValue?.model !== change.value.model
	)
}
