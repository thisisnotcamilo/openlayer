import type { SessionChangeMessage } from '@/collections/types'
type SdkPermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'auto'

export function mapToSdkPermissionMode(dbMode: string | null | undefined): SdkPermissionMode {
	switch (dbMode) {
		case 'bypass':
			return 'bypassPermissions'
		case 'accept_edits':
			return 'acceptEdits'
		case 'auto':
			return 'auto'
		default:
			return 'default'
	}
}

export function isPermissionModeChangeEvent(change: SessionChangeMessage, sessionId: string): boolean {
	return (
		change.type === 'update' &&
		change.value.id === sessionId &&
		change.previousValue?.permissions_mode !== change.value.permissions_mode
	)
}
