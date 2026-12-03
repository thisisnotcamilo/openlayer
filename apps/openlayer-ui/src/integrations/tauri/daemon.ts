import type { DaemonDiedEvent, DaemonLaunchResult, DaemonSyncMode } from '@openlayer/openlayer-electron-rpc'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { toast } from 'sonner'

import { invokeForConnectedServer } from '@/integrations/tauri/servers'
import { activeServer } from '@/lib/active-server'
import { logger } from '@/lib/logger'
import { isTauri } from '@/lib/utils'

export async function getHostId(): Promise<string | null> {
	if (!isTauri()) {
		return null
	}

	try {
		return await invokeForConnectedServer<string>('get_host_id')
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to get host ID', { error: message })
		toast.error('Could not initialize device ID', {
			description: message,
		})
		return null
	}
}

export async function startDaemon(
	token: string,
	userId: string,
	syncMode: DaemonSyncMode,
	verifiedClaudePath: string | null,
): Promise<DaemonLaunchResult | null> {
	if (!isTauri()) {
		return null
	}

	// Skip daemon spawn in dev mode - turbo-managed daemon handles this
	if (import.meta.env.DEV && !import.meta.env.VITE_FORCE_DAEMON_IN_DEV) {
		logger.debug('Skipping daemon spawn in dev mode (using turbo-managed daemon)')
		return null
	}

	try {
		logger.info('Starting daemon with requested sync mode', {
			userId,
			syncMode,
			verifiedClaudePath,
		})

		return await invokeForConnectedServer<DaemonLaunchResult>('start_daemon', {
			serverId: activeServer().profile?.id,
			token,
			userId,
			syncMode,
			verifiedClaudePath,
		})
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		const failure = error instanceof Error ? error : new Error(message)
		logger.error('Failed to start daemon', { error: message })
		throw failure
	}
}

export async function stopDaemon(userId: string): Promise<boolean> {
	if (!isTauri()) {
		return false
	}

	try {
		await invokeForConnectedServer<void>('stop_daemon', { userId })
		return true
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to stop coding agent', { error: message })
		toast.error('Could not stop the daemon', {
			description: message,
		})
		return false
	}
}

export async function setDaemonManagement(enabled: boolean): Promise<void> {
	if (!isTauri()) return
	await invokeForConnectedServer<void>('set_daemon_management', { serverId: activeServer().profile?.id, enabled })
}

export async function isDaemonRunning(userId: string): Promise<boolean> {
	if (!isTauri()) {
		return false
	}

	try {
		return await invokeForConnectedServer<boolean>('is_daemon_running', { userId })
	} catch (error) {
		logger.error('Failed to check daemon status', { error })
		return false
	}
}

export async function onDaemonDied(callback: (event: DaemonDiedEvent) => void): Promise<UnlistenFn | null> {
	if (!isTauri()) {
		return null
	}

	try {
		return await listen<DaemonDiedEvent>('daemon-died', (event) => {
			callback(event.payload)
		})
	} catch (error) {
		logger.error('Failed to listen for daemon-died events', { error })
		return null
	}
}
