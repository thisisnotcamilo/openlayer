import type {
	WorkspaceCopyGlobsResult,
	WorkspaceCreateResult,
	WorkspacePreflightResult,
	WorkspaceRemoveAllResult,
	WorkspaceRepoInput as NativeWorkspaceRepoInput,
	WorkspaceRunSetupInput,
	WorkspaceRunSetupResult,
} from '@openlayer/openlayer-electron-rpc'
import { invoke } from '@tauri-apps/api/core'

import { isTauri } from '@/lib/utils'

export type { WorkspaceRepoCreateResult } from '@openlayer/openlayer-electron-rpc'

/** The native side reads only its own fields; the rest ride along for the TypeScript setup flow. */
export interface WorkspaceRepoInput extends NativeWorkspaceRepoInput {
	branchRemote?: string
	setupCommand: string
}

export async function workspacePreflight(input: {
	selectedDirectory: string
	repos: WorkspaceRepoInput[]
}): Promise<WorkspacePreflightResult> {
	if (!isTauri()) {
		return {
			ok: false,
			repos: [
				{
					localPath: '',
					targetPath: '',
					ok: false,
					error: 'Workspace setup is only available in the desktop app.',
				},
			],
		}
	}
	return invoke<WorkspacePreflightResult>('workspace_preflight', { input })
}

export async function workspaceCreate(input: {
	selectedDirectory: string
	repos: WorkspaceRepoInput[]
}): Promise<WorkspaceCreateResult> {
	if (!isTauri()) {
		return {
			ok: false,
			repos: [
				{
					localPath: '',
					targetPath: '',
					expandedTargetPath: '',
					resolvedSourceRef: null,
					remoteUrl: null,
					resolvedSha: null,
					ok: false,
					error: 'Workspace setup is only available in the desktop app.',
				},
			],
		}
	}
	return invoke<WorkspaceCreateResult>('workspace_create', { input })
}

export async function workspaceCopyGlobs(input: {
	selectedDirectory: string
	repos: WorkspaceRepoInput[]
}): Promise<WorkspaceCopyGlobsResult> {
	if (!isTauri()) {
		return {
			ok: false,
			repos: [
				{
					localPath: '',
					filesCopied: 0,
					ok: false,
					error: 'Workspace setup is only available in the desktop app.',
				},
			],
		}
	}
	return invoke<WorkspaceCopyGlobsResult>('workspace_copy_globs', { input })
}

export async function workspaceRunSetup(input: WorkspaceRunSetupInput): Promise<WorkspaceRunSetupResult> {
	if (!isTauri()) {
		return {
			localPath: input.localPath,
			ok: false,
			exitCode: -1,
			stdout: '',
			stderr: '',
			error: 'Workspace setup is only available in the desktop app.',
		}
	}
	return invoke<WorkspaceRunSetupResult>('workspace_run_setup', { input })
}

export async function workspaceRemoveAll(input: {
	selectedDirectory: string
	repos: WorkspaceRepoInput[]
}): Promise<WorkspaceRemoveAllResult> {
	if (!isTauri()) {
		return { ok: false, failedRemovals: [], error: 'Workspace setup is only available in the desktop app.' }
	}
	return invoke<WorkspaceRemoveAllResult>('workspace_remove_all', { input })
}
