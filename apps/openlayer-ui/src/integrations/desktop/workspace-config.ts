import * as tauriWorkspace from '@/integrations/tauri/workspace-config'
import { isTauri } from '@/lib/utils'
import type { WorkspaceConfigReadResult, WorkspaceConfigWriteInput } from '@/lib/workspace-config-schema'

export async function readWorkspaceConfig(
	directory: string,
	target: 'repo' | 'local',
): Promise<WorkspaceConfigReadResult> {
	if (isTauri()) return tauriWorkspace.readWorkspaceConfig(directory, target)
	return { content: null, exists: false }
}

export async function writeWorkspaceConfig(input: WorkspaceConfigWriteInput): Promise<void> {
	if (isTauri()) return tauriWorkspace.writeWorkspaceConfig(input)
}

export async function getEditorEnvironment(): Promise<string | null> {
	if (isTauri()) return (await import('@/integrations/tauri/editor')).getEditorEnv()
	return null
}
