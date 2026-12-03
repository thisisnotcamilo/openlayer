import type { WorkspaceSpec } from '@openlayer/schemas/effect/workspace'

import type { WorkspaceRepoInput } from '@/integrations/tauri/workspace-setup'

import { interpolateTemplate, repoBasename } from './workspace-config'
import type { EffectiveRepoEntry, EffectiveWorkspaceConfig } from './workspace-config-schema'

/** targetPath stays tilde-prefixed because Rust handles tilde expansion. */
export function renderRepoInput(
	repo: EffectiveRepoEntry,
	{
		taskSlug,
		selectedDirectory,
		pathTemplate,
		branchTemplate,
	}: {
		taskSlug: string
		selectedDirectory: string
		pathTemplate: string
		branchTemplate: string
	},
): WorkspaceRepoInput {
	const basename = repoBasename(repo.localPath, selectedDirectory)

	const targetPath = interpolateTemplate(pathTemplate, {
		TASKSLUG: taskSlug,
		REPOBASENAME: basename,
	})

	const branch = interpolateTemplate(branchTemplate, {
		TASKSLUG: taskSlug,
	})

	const result = {
		localPath: repo.localPath,
		targetPath,
		branch,
		sourceRef: repo.sourceRef,
		branchRemote: repo.branchRemote,
		setupCommand: repo.setupCommand,
		copyGlobs: repo.copyGlobs,
	}
	console.log('[renderRepoInput] repo.copyGlobs:', repo.copyGlobs, 'result.copyGlobs:', result.copyGlobs)
	return result
}

export function renderAllRepoInputs(
	config: EffectiveWorkspaceConfig,
	{
		taskSlug,
		selectedDirectory,
	}: {
		taskSlug: string
		selectedDirectory: string
	},
): WorkspaceRepoInput[] {
	return config.repos.map((repo) =>
		renderRepoInput(repo, {
			taskSlug,
			selectedDirectory,
			pathTemplate: config.pathTemplate,
			branchTemplate: config.branchTemplate,
		}),
	)
}

export function renderWorkspaceSpec({
	config,
	selectedDirectory,
	repoInputs,
}: {
	config: EffectiveWorkspaceConfig
	selectedDirectory: string
	repoInputs: WorkspaceRepoInput[]
}): WorkspaceSpec {
	const baseDirectory = deriveWorkspaceBaseDirectory(repoInputs)
	if (!baseDirectory.ok) throw new Error(baseDirectory.error)
	const reposByLocalPath = new Map(config.repos.map((repo) => [repo.localPath, repo]))

	return {
		specVersion: 1,
		directory: selectedDirectory,
		workspaceBaseDirectory: baseDirectory.baseDir,
		setupBlocksFirstSession: config.setupBlocksFirstSession,
		repos: repoInputs.map((input) => {
			const repo = reposByLocalPath.get(input.localPath)
			if (!repo) throw new Error(`No effective repo entry found for workspace repo "${input.localPath}"`)
			const workspaceSpecRepo: WorkspaceSpec['repos'][number] = {
				localPath: input.localPath,
				targetPath: input.targetPath,
				branch: input.branch,
				sourceRef: input.sourceRef,
				copyGlobs: input.copyGlobs,
				primary: repo.primary,
			}
			if (input.branchRemote) workspaceSpecRepo.branchRemote = input.branchRemote
			if (input.setupCommand) workspaceSpecRepo.setupCommand = input.setupCommand
			return workspaceSpecRepo
		}),
	}
}

export function applyPrimaryRepoSelection(
	repos: EffectiveRepoEntry[],
	primaryOverrideLocalPath: string | null,
): EffectiveRepoEntry[] {
	if (repos.length === 1) {
		return repos.map((repo) => ({ ...repo, primary: true }))
	}
	if (primaryOverrideLocalPath !== null && repos.some((repo) => repo.localPath === primaryOverrideLocalPath)) {
		return repos.map((repo) => ({ ...repo, primary: repo.localPath === primaryOverrideLocalPath }))
	}
	return repos
}

function parentDirectory(path: string): string | null {
	const trimmed = path.replace(/\/+$/, '')
	const idx = trimmed.lastIndexOf('/')
	if (idx < 0) return null
	if (idx === 0) return trimmed.length > 1 ? '/' : null
	return trimmed.slice(0, idx)
}

export function deriveWorkspaceBaseDirectory(
	inputs: WorkspaceRepoInput[],
): { ok: true; baseDir: string } | { ok: false; error: string } {
	const [first, ...rest] = inputs
	if (!first) {
		return { ok: false, error: 'No repositories selected for workspace setup' }
	}

	const baseDir = parentDirectory(first.targetPath)
	if (baseDir === null) {
		return {
			ok: false,
			error: `Cannot derive a workspace directory from target path "${first.targetPath}". Check the pathTemplate in your workspace config.`,
		}
	}

	for (const input of rest) {
		const parent = parentDirectory(input.targetPath)
		if (parent !== baseDir) {
			return {
				ok: false,
				error: `All worktree target paths must share one parent directory, but "${first.targetPath}" and "${input.targetPath}" do not. Check the pathTemplate in your workspace config.`,
			}
		}
	}

	return { ok: true, baseDir }
}

export const LARGE_WORKSPACE_REPO_THRESHOLD = 5

export function isLargeWorkspace(config: EffectiveWorkspaceConfig): boolean {
	return config.repos.length > LARGE_WORKSPACE_REPO_THRESHOLD
}

export function needsLargeWorkspaceConfirmation(
	config: EffectiveWorkspaceConfig,
	{ allowedThisTime, alwaysAllow }: { allowedThisTime: boolean; alwaysAllow: boolean },
): boolean {
	if (!isLargeWorkspace(config)) return false
	if (alwaysAllow) return false
	if (allowedThisTime) return false
	return true
}
