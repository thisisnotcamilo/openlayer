import type { PtyEvent } from '@openlayer/openlayer-electron-rpc'
import { Channel, invoke } from '@tauri-apps/api/core'

import { logger } from '@/lib/logger'
import { isTauri } from '@/lib/utils'

export function createPtyEventChannel(onEvent: (event: PtyEvent) => void): Channel<PtyEvent> {
	const channel = new Channel<PtyEvent>()
	channel.onmessage = onEvent
	return channel
}

export async function createPty(cwd: string, onEvent: Channel<PtyEvent>): Promise<string | null> {
	if (!isTauri()) {
		return null
	}

	try {
		return await invoke<string>('pty_create', { cwd, onEvent })
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to create PTY', { error: message, cwd })
		throw new Error(message)
	}
}

export async function attachPty(ptyId: string, onEvent: Channel<PtyEvent>): Promise<void> {
	if (!isTauri()) {
		return
	}

	try {
		await invoke<void>('pty_attach', { ptyId, onEvent })
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to attach to PTY', { error: message, ptyId })
		throw new Error(message)
	}
}

export async function detachPty(ptyId: string): Promise<void> {
	if (!isTauri()) {
		return
	}

	try {
		await invoke<void>('pty_detach', { ptyId })
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to detach PTY', { error: message, ptyId })
	}
}

export async function writePty(ptyId: string, data: Uint8Array): Promise<void> {
	if (!isTauri()) {
		return
	}

	try {
		await invoke<void>('pty_write', { ptyId, data: Array.from(data) })
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to write to PTY', { error: message, ptyId })
		throw new Error(message)
	}
}

export async function resizePty(ptyId: string, cols: number, rows: number): Promise<void> {
	if (!isTauri()) {
		return
	}

	try {
		await invoke<void>('pty_resize', { ptyId, cols, rows })
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to resize PTY', { error: message, ptyId, cols, rows })
		throw new Error(message)
	}
}

export async function killPty(ptyId: string): Promise<void> {
	if (!isTauri()) {
		return
	}

	try {
		await invoke<void>('pty_kill', { ptyId })
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to kill PTY', { error: message, ptyId })
	}
}

export async function listPtys(): Promise<string[]> {
	if (!isTauri()) {
		return []
	}

	try {
		return await invoke<string[]>('pty_list')
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		logger.error('Failed to list PTYs', { error: message })
		return []
	}
}
