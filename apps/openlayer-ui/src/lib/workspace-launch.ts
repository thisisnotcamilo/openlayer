import { deriveWorkspaceView, type WorkspaceView } from '@openlayer/db/utils/workspace-view'
import type { WorkspaceSetupState, WorkspaceSpec, WorkspaceState } from '@openlayer/schemas/effect/workspace'

export function requiresRepositoryDirectoryForLaunch(input: {
	worktreeTiming: string | null | undefined
	workspaceSpec: WorkspaceSpec | null | undefined
	hasHostSetupRow: boolean
}): boolean {
	return input.worktreeTiming === 'now' && input.workspaceSpec != null && !input.hasHostSetupRow
}

export interface WorkspaceLaunchChoice {
	path: string
	label: string
	kind: 'root' | 'repo'
	primary: boolean
	description?: string
}

export interface WorkspaceLaunchInputs {
	workspaceView: WorkspaceView | null
	workspaceSpec: WorkspaceSpec | null
	workspaceSetupState: WorkspaceSetupState | null
	workspaceState: WorkspaceState | null
	userWorkspaceBaseDirectory: string | null
	homeDirectory: string | null
}

function expandTildePath(path: string, homeDirectory: string | null | undefined): string {
	if (!homeDirectory) return path
	if (path !== '~' && !path.startsWith('~/')) return path
	const home = homeDirectory.replace(/[\\/]+$/, '')
	return `${home}${path.slice(1)}`
}

function joinWorkspacePath(base: string, segment: string): string {
	const cleanBase = base.replace(/\/+$/, '')
	const cleanSegment = segment.replace(/^\/+/, '')
	return `${cleanBase}/${cleanSegment}`
}

export function resolveWorkspaceBaseDirectory(
	workspaceView: WorkspaceView | null,
	userWorkspaceBaseDirectory: string | null,
): string | null {
	if (!workspaceView || workspaceView.repos.length <= 1) return null
	if (workspaceView.source === 'workspace_spec' && workspaceView.repos.some((repo) => repo.materialized)) {
		return workspaceView.workspaceBaseDirectory
	}
	const userBase = userWorkspaceBaseDirectory?.trim()
	return userBase ? userBase : workspaceView.workspaceBaseDirectory
}

const resolveInputWorkspaceView = (inputs: WorkspaceLaunchInputs): WorkspaceView | null =>
	inputs.workspaceView ??
	deriveWorkspaceView({
		workspaceSpec: inputs.workspaceSpec,
		workspaceSetupState: inputs.workspaceSetupState,
		legacyWorkspaceState: inputs.workspaceState,
	})

function resolveWorkspaceLaunchBase(inputs: WorkspaceLaunchInputs): string | null {
	const base = resolveWorkspaceBaseDirectory(resolveInputWorkspaceView(inputs), inputs.userWorkspaceBaseDirectory)
	if (!base) return null
	return expandTildePath(base, inputs.homeDirectory)
}

const resolveRepoLaunchPath = (
	workspaceView: WorkspaceView,
	repo: WorkspaceView['repos'][number],
	base: string,
	homeDirectory: string | null | undefined,
): string =>
	workspaceView.source === 'workspace_spec' && repo.materialized
		? expandTildePath(repo.targetPath, homeDirectory)
		: joinWorkspacePath(base, repo.relativePath)

export function deriveWorkspaceLaunchChoices(inputs: WorkspaceLaunchInputs): WorkspaceLaunchChoice[] {
	const base = resolveWorkspaceLaunchBase(inputs)
	const workspaceView = resolveInputWorkspaceView(inputs)
	if (!base || !workspaceView) return []
	return [
		{ path: base, label: 'workspace root', kind: 'root', primary: false },
		...workspaceView.repos.map<WorkspaceLaunchChoice>((repo) => {
			const choice: WorkspaceLaunchChoice = {
				path: resolveRepoLaunchPath(workspaceView, repo, base, inputs.homeDirectory),
				label: repo.relativePath,
				kind: 'repo',
				primary: repo.primary,
			}
			if (repo.description !== undefined) choice.description = repo.description
			return choice
		}),
	]
}

export function deriveWorkspacePrimaryLaunchDirectory(inputs: WorkspaceLaunchInputs): string | null {
	const base = resolveWorkspaceLaunchBase(inputs)
	const workspaceView = resolveInputWorkspaceView(inputs)
	if (!base || !workspaceView) return null
	const primaryRepo = workspaceView.repos.find((repo) => repo.primary) ?? workspaceView.repos[0]
	if (!primaryRepo) return null
	return resolveRepoLaunchPath(workspaceView, primaryRepo, base, inputs.homeDirectory)
}

interface HostScopedTaskDirectoryInput {
	taskOwnerUserId: string | null
	userId: string | undefined
	hostId: string
	userSettings?: { host_id: string | null; working_directory: string | null }
	setupRows: ReadonlyArray<{
		host_id: string
		resolved_workspace_spec?: { repos: ReadonlyArray<{ targetPath: string; primary: boolean }> } | null
	}>
	plannedWorkspaceDirectory?: string | null
	fallback: string
}

export function resolveHostScopedTaskDirectory(input: HostScopedTaskDirectoryInput): string {
	const hostSetupRow = input.setupRows.find((row) => row.host_id === input.hostId)
	if (input.plannedWorkspaceDirectory) {
		if (!hostSetupRow) return input.plannedWorkspaceDirectory
		return (
			hostSetupRow.resolved_workspace_spec?.repos.find((repo) => repo.primary)?.targetPath ??
			input.plannedWorkspaceDirectory
		)
	}
	if (!input.userId || input.taskOwnerUserId === input.userId) return input.fallback
	if (input.userSettings?.host_id === input.hostId && input.userSettings.working_directory?.trim()) {
		return input.userSettings.working_directory.trim()
	}
	const mapping = hostSetupRow?.resolved_workspace_spec
	return mapping?.repos.find((repo) => repo.primary)?.targetPath ?? input.fallback
}
