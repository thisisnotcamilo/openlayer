import type { WorkspaceConfigReadResult as NativeWorkspaceConfigReadResult } from '@openlayer/openlayer-electron-rpc'
import { invoke } from '@tauri-apps/api/core'

import { isTauri } from '@/lib/utils'
import type { WorkspaceConfigReadResult, WorkspaceConfigWriteInput } from '@/lib/workspace-config-schema'

export async function readWorkspaceConfig(
	directory: string,
	target: 'repo' | 'local',
): Promise<WorkspaceConfigReadResult> {
	if (!isTauri()) return { content: null, exists: false }
	try {
		return await invoke<NativeWorkspaceConfigReadResult>('workspace_config_read', { directory, target })
	} catch (err) {
		console.error('[workspace-config] readWorkspaceConfig failed:', err)
		return { content: null, exists: false }
	}
}

export async function writeWorkspaceConfig(input: WorkspaceConfigWriteInput): Promise<void> {
	if (!isTauri()) return
	await invoke<void>('workspace_config_write', input)
}
