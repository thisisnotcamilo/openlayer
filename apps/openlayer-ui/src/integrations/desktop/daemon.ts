import {
	AuthenticationFailed,
	type DaemonLaunchResult,
	type DaemonLifecycleEvent,
	type DaemonSyncMode,
	RestartFailed,
	UnexpectedExit,
} from '@openlayer/openlayer-electron-rpc'

import * as tauriDaemon from '@/integrations/tauri/daemon'
import { isTauri } from '@/lib/utils'

export function shouldStartManagedDaemon(): boolean {
	if (!isTauri()) return false
	return !import.meta.env.DEV || Boolean(import.meta.env.VITE_FORCE_DAEMON_IN_DEV)
}

export async function startDaemon(
	token: string,
	userId: string,
	syncMode: DaemonSyncMode,
	verifiedClaudePath: string | null,
): Promise<DaemonLaunchResult | null> {
	if (isTauri()) return tauriDaemon.startDaemon(token, userId, syncMode, verifiedClaudePath)
	return null
}

export async function stopDaemon(userId: string): Promise<boolean> {
	if (isTauri()) return tauriDaemon.stopDaemon(userId)
	return false
}

export async function setDaemonManagement(enabled: boolean): Promise<void> {
	if (isTauri()) return tauriDaemon.setDaemonManagement(enabled)
}

export function isDaemonRunning(userId: string): Promise<boolean> {
	if (isTauri()) return tauriDaemon.isDaemonRunning(userId)
	return Promise.resolve(false)
}

export async function onDaemonLifecycleEvent(
	callback: (event: DaemonLifecycleEvent) => void,
): Promise<(() => void) | null> {
	if (!isTauri()) return null
	return tauriDaemon.onDaemonDied((event) => {
		if (event.auth_failure_message) {
			callback(
				AuthenticationFailed.make({
					userId: event.user_id,
					message: event.auth_failure_message,
				}),
			)
			return
		}
		callback(
			event.will_retry
				? UnexpectedExit.make({
						userId: event.user_id,
						exitCode: event.exit_code,
					})
				: RestartFailed.make({
						userId: event.user_id,
						message: 'Automatic daemon restart failed',
					}),
		)
	})
}
