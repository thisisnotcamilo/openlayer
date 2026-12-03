import type { PtyEvent } from '@openlayer/openlayer-electron-rpc'

import { useTerminalRuntimeStore } from '@/hooks/stores/terminalRuntimeStore'
import { useTerminalStore } from '@/hooks/stores/terminalStore'
import { logger } from '@/lib/logger'
import { isTauri } from '@/lib/utils'

export type { PtyEvent }

export type PtyEventListener = (event: PtyEvent) => void

const loadTauriPty = () => import('@/integrations/tauri/pty')

export async function createPty(cwd: string, onEvent: PtyEventListener): Promise<string | null> {
	if (isTauri()) {
		const tauriPty = await loadTauriPty()
		return tauriPty.createPty(cwd, tauriPty.createPtyEventChannel(onEvent))
	}
	return null
}

export async function attachPty(ptyId: string, onEvent: PtyEventListener): Promise<void> {
	if (isTauri()) {
		const tauriPty = await loadTauriPty()
		return tauriPty.attachPty(ptyId, tauriPty.createPtyEventChannel(onEvent))
	}
}

export async function detachPty(ptyId: string): Promise<void> {
	if (isTauri()) return (await loadTauriPty()).detachPty(ptyId)
}

export async function writePty(ptyId: string, data: Uint8Array): Promise<void> {
	if (isTauri()) return (await loadTauriPty()).writePty(ptyId, data)
}

export async function resizePty(ptyId: string, cols: number, rows: number): Promise<void> {
	if (isTauri()) return (await loadTauriPty()).resizePty(ptyId, cols, rows)
}

export async function killPty(ptyId: string): Promise<void> {
	if (isTauri()) return (await loadTauriPty()).killPty(ptyId)
}

export async function listPtys(): Promise<ReadonlyArray<string>> {
	if (isTauri()) return (await loadTauriPty()).listPtys()
	return []
}

export function cleanupPtyForSession(storageKey: string): void {
	const runtimeStore = useTerminalRuntimeStore.getState()
	const pty = runtimeStore.getPty(storageKey)
	if (pty?.state === 'active') {
		void killPty(pty.ptyId).catch((error) => {
			logger.error('Failed to clean up PTY for session', { ptyId: pty.ptyId, error })
		})
	}
	runtimeStore.clearPty(storageKey)
}

/** A task-bound session's terminal belongs to the task, so it outlives the session leaving it. */
export function releaseStandaloneSessionTerminal(session: { id: string; task_id: string | null }): void {
	if (session.task_id) return
	cleanupPtyForSession(session.id)
	useTerminalStore.getState().clearTerminalState(session.id)
}
