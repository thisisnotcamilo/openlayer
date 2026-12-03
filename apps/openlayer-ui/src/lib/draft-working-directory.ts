import { getPrimaryTargetDirectory } from '@openlayer/db/utils/repository-directory'
import type { WorkspaceSetupState, WorkspaceSpec, WorkspaceState } from '@openlayer/schemas/effect/workspace'

import { deriveWorkspacePrimaryLaunchDirectory } from '@/lib/workspace-launch'

export interface ResolveDraftWorkingDirectoryInputs {
	existingDraft: { working_directory?: string | null } | null | undefined
	workingDirectoryParam: string | undefined
	userTaskSettings: { working_directory?: string | null; workspace_base_directory?: string | null } | null | undefined
	task:
		| {
				resource_owner_user_id?: string | null
				default_working_directory?: string | null
				worktree_timing?: string | null
				workspace_spec: WorkspaceSpec | null
				workspace_state: WorkspaceState | null
		  }
		| null
		| undefined
	userId: string | undefined
	defaultDirectory: string
	workspaceSetupState: WorkspaceSetupState | null
	homeDirectory: string | null
}

export function resolveEffectiveDraftWorkingDirectory(
	selectedWorkingDirectory: string | null | undefined,
	plannedWorkspaceDirectory: string | null | undefined,
): string {
	return selectedWorkingDirectory || plannedWorkspaceDirectory || ''
}

export function resolveDraftWorkingDirectory(inputs: ResolveDraftWorkingDirectoryInputs): string {
	const { existingDraft, workingDirectoryParam, userTaskSettings, task, userId, defaultDirectory, homeDirectory } =
		inputs
	const plannedWorkspaceDirectory =
		task?.worktree_timing === 'now' && task.workspace_spec && inputs.workspaceSetupState === null
			? getPrimaryTargetDirectory(task.workspace_spec)
			: undefined
	return (
		existingDraft?.working_directory ??
		workingDirectoryParam ??
		plannedWorkspaceDirectory ??
		userTaskSettings?.working_directory ??
		(task?.resource_owner_user_id === userId ? task?.default_working_directory : undefined) ??
		deriveWorkspacePrimaryLaunchDirectory({
			workspaceView: null,
			workspaceSpec: task ? task.workspace_spec : null,
			workspaceSetupState: inputs.workspaceSetupState,
			workspaceState: task ? task.workspace_state : null,
			userWorkspaceBaseDirectory: userTaskSettings?.workspace_base_directory ?? null,
			homeDirectory,
		}) ??
		defaultDirectory
	)
}
