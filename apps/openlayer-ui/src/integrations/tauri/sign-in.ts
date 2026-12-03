import type { SessionStore, StoredSession } from '@openlayer/auth-client'
import type { SessionWriteError } from '@openlayer/openlayer-electron-rpc'
import { invoke } from '@tauri-apps/api/core'

import { invokeForConnectedServer } from '@/integrations/tauri/servers'

export const keychainSessionStore: SessionStore = {
	read: () => invokeForConnectedServer<StoredSession | null>('session_keychain_read'),
	write: (session) => invokeForConnectedServer<void>('session_keychain_write', { session }),
	clear: () => invokeForConnectedServer<void>('session_keychain_clear'),
}

/** The keychain write rejects with this when the device has no keyring service to store the session in. */
export function isNoSecretStorageError(
	error: unknown,
): error is Extract<SessionWriteError, { kind: 'noSecretStorage' }> {
	return typeof error === 'object' && error !== null && 'kind' in error && error.kind === 'noSecretStorage'
}

export const beginLoopbackRedirect = (): Promise<string> => invoke<string>('begin_loopback_redirect')
