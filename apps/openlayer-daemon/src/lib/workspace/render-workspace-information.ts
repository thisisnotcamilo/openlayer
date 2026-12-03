import { normalize, relative, resolve, sep } from 'node:path'

import type { WorkspaceView, WorkspaceViewRepo } from '@openlayer/db/utils/workspace-view'
import type { WorkspaceSetupError, WorkspaceSetupState, WorkspaceSpec } from '@openlayer/schemas/effect/workspace'

import { normalizePath } from '@/lib/utils'

export function expandedWorkspaceBaseDirectory(state: WorkspaceView): string {
	return normalize(normalizePath(state.workspaceBaseDirectory))
}

export function workspaceRepoDirectories(state: WorkspaceView, sessionCwd: string): string[] {
	const cwd = resolve(sessionCwd)
	return state.repos.map((repo) => normalize(normalizePath(repo.targetPath))).filter((dir) => resolve(dir) !== cwd)
}

export function materializedWorkspaceRepoDirectories(state: WorkspaceView, sessionCwd: string): string[] {
	const cwd = resolve(sessionCwd)
	return state.repos
		.filter((repo) => repo.materialized)
		.map((repo) => normalize(normalizePath(repo.targetPath)))
		.filter((dir) => resolve(dir) !== cwd)
}

const PRIMARY_LABEL = 'primary/default launch repo'

function relativeDisplayPath(from: string, to: string): string {
	const rel = relative(from, to) || '.'
	const display = sep === '/' ? rel : rel.split(sep).join('/')
	return display.startsWith('.') ? display : `./${display}`
}

type RepoLine = {
	displayPath: string
	description?: string
	primary: boolean
}

function renderRepoLines(lines: RepoLine[]): string {
	if (lines.length === 0) return ''
	const width = Math.max(...lines.map((line) => line.displayPath.length))
	return lines
		.map((line) => {
			const labelParts: string[] = []
			if (line.description) labelParts.push(line.description)
			if (line.primary) labelParts.push(PRIMARY_LABEL)
			const label = labelParts.join(' · ')
			if (!label) return `  ${line.displayPath}`
			return `  ${line.displayPath.padEnd(width + 4)}${label}`
		})
		.join('\n')
}

function repoLinesFor(repos: readonly WorkspaceViewRepo[], cwd: string): RepoLine[] {
	return repos.map((repo) => ({
		displayPath: relativeDisplayPath(cwd, normalizePath(repo.targetPath)),
		description: repo.description,
		primary: repo.primary,
	}))
}

export function renderWorkspaceInformation(state: WorkspaceView, sessionCwd: string, expandedBaseDir: string): string {
	const cwd = resolve(sessionCwd)
	const base = resolve(expandedBaseDir)
	const baseDisplay = state.workspaceBaseDirectory.endsWith('/')
		? state.workspaceBaseDirectory
		: `${state.workspaceBaseDirectory}/`

	const cwdRepo = state.repos.find((repo) => resolve(normalizePath(repo.targetPath)) === cwd)

	if (cwd === base) {
		return [
			'<workspace_information>',
			'You are working in a multi-repo workspace rooted at',
			baseDisplay,
			'',
			'Your working directory is the workspace root. It is NOT itself a git',
			'repository — each repository below is checked out in its own',
			'subdirectory. Run git, gh, build, and test commands from inside the',
			'relevant repository directory, not from the workspace root.',
			'',
			'The following repositories are available to you:',
			'',
			renderRepoLines(repoLinesFor(state.repos, cwd)),
			'',
			'Skills and instruction files (CLAUDE.md / AGENTS.md) from every repo',
			'above are loaded and available.',
			'Repo-local Claude settings and MCP-style configuration are governed by',
			'the session launch directory, not universally by additional directories.',
			'</workspace_information>',
		].join('\n')
	}

	if (cwdRepo) {
		const siblings = state.repos.filter((repo) => repo !== cwdRepo)
		const cwdDescription = cwdRepo.description ? ` (${cwdRepo.description})` : ''
		const cwdSentence = cwdRepo.primary
			? `Your working directory is ./${cwdRepo.relativePath}${cwdDescription},\nthe ${PRIMARY_LABEL} for this workspace.`
			: `Your working directory is ./${cwdRepo.relativePath}${cwdDescription}.`

		return [
			'<workspace_information>',
			'You are working inside one repository of a multi-repo workspace rooted at',
			baseDisplay,
			'',
			cwdSentence,
			'The other repositories in this workspace are available to you as',
			'sibling directories:',
			'',
			renderRepoLines(repoLinesFor(siblings, cwd)),
			'',
			'Run git, gh, build, and test commands from inside the',
			'relevant repository directory.',
			'',
			'Skills and instruction files (CLAUDE.md / AGENTS.md) from every repo',
			'in the workspace are loaded and available.',
			'Claude settings and MCP-style configuration are loaded according to the',
			'current launch directory.',
			'</workspace_information>',
		].join('\n')
	}

	return [
		'<workspace_information>',
		'You are working in a session that belongs to a multi-repo workspace rooted at',
		baseDisplay,
		'',
		'The repositories in this workspace are available to you at the following',
		'paths (relative to your working directory):',
		'',
		renderRepoLines(repoLinesFor(state.repos, cwd)),
		'',
		'Run git, gh, build, and test commands from inside the',
		'relevant repository directory.',
		'',
		'Skills and instruction files (CLAUDE.md / AGENTS.md) from every repo',
		'in the workspace are loaded and available.',
		'Repo-local Claude settings and MCP-style configuration are governed by',
		'the session launch directory, not universally by additional directories.',
		'</workspace_information>',
	].join('\n')
}

export interface WorkspaceSetupStatusLine {
	readonly displayPath: string
	readonly action: string
	readonly outcome: 'RUNNING' | 'FAILED' | 'SKIPPED BY USER'
}

export function renderWorkspaceSetupStatusBlock(
	lines: readonly WorkspaceSetupStatusLine[],
	error: Pick<WorkspaceSetupError, 'message' | 'stderr'> | null,
): string | null {
	if (lines.length === 0 && error === null) return null
	const errorDetails: string[] = []
	if (error !== null) {
		errorDetails.push('', `Current setup error: ${error.message}`)
		if (error.stderr) errorDetails.push(`stderr: ${error.stderr}`)
	}
	return [
		'<workspace_setup_status>',
		'Note that the following setup steps may still be running, but you can start working while they are running.',
		'',
		...lines.map((line) => `${line.displayPath} - ${line.action} - ${line.outcome}`),
		...errorDetails,
		'</workspace_setup_status>',
	].join('\n')
}

export function renderWorkspaceSetupProgress(
	state: WorkspaceSetupState,
	error: WorkspaceSetupError | null,
	spec: WorkspaceSpec,
): string | null {
	const unfinished = state.repos.filter((repo) => repo.status !== 'done')
	const acceptedSkips = state.acceptedSkips ?? []

	const specRepos = new Map(spec.repos.map((repo) => [repo.localPath, repo]))
	const lines: WorkspaceSetupStatusLine[] = unfinished.map((repo) => {
		const configuredCommand = specRepos.get(repo.localPath)?.setupCommand
		const action = repo.status === 'setup_command' && configuredCommand ? configuredCommand : repo.status
		const failed = error?.localPath === repo.localPath && error.stage === repo.status
		const displayPath = repo.localPath === '.' ? './' : repo.localPath
		return { displayPath, action, outcome: failed ? 'FAILED' : 'RUNNING' }
	})
	for (const skip of acceptedSkips) {
		lines.push({ displayPath: skip.localPath, action: skip.command ?? skip.stage, outcome: 'SKIPPED BY USER' })
	}
	return renderWorkspaceSetupStatusBlock(lines, error)
}
