/**
 * Config file locations relative to the selected working directory:
 *   .openlayer/workspace.json         shared repo/team configuration
 *   .openlayer/workspace.local.json   sparse user/machine-specific overrides
 *
 * Merge rules:
 *   - Effective root fields: defaults → workspace.json → workspace.local.json
 *   - repos[]: additive merge by localPath
 *     - Local entry with existing localPath merges into that entry
 *     - Local entry with new localPath adds a repo
 *     - Local entry with $patch: "delete" removes the repo
 *   - copyGlobs: additive merge with de-duplication
 *   - disabled: sourced from the most specific file that sets it
 */

import type {
	EffectiveRepoEntry,
	EffectiveWorkspaceConfig,
	WorkspaceConfigFile,
	WorkspaceLocalConfigFile,
	WorkspaceLocalRepoEntry,
	WorkspaceRepoEntry,
} from './workspace-config-schema'
import { WorkspaceConfigFileSchema, WorkspaceLocalConfigFileSchema } from './workspace-config-schema'

type WorkspaceConfigParseErrorType = 'missing' | 'invalid_json' | 'schema_error'

export type WorkspaceConfigParseResult<T> =
	| { ok: true; data: T }
	| { ok: false; error: { type: WorkspaceConfigParseErrorType; message: string } }

export const WORKSPACE_CONFIG_DEFAULTS = {
	disabled: false,
	setupBlocksFirstSession: false,
	pathTemplate: '~/.openlayer/workspaces/{{ TASKSLUG }}/{{ REPOBASENAME }}',
	branchTemplate: '{{ TASKSLUG }}',
	sourceRef: 'origin/main',
	setupCommand: '',
	copyGlobs: [
		'.env',
		'.env.local',
		'.env.development.local',
		'.claude/settings.local.json',
		'.openlayer/workspace.json',
		'.openlayer/workspace.local.json',
	],
} as const

const DEFAULT_SINGLE_REPO_ENTRY: WorkspaceRepoEntry = {
	localPath: '.',
	description: 'Selected repository',
	primary: true,
}

function formatSchemaError(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
	const firstIssue = error.issues[0]
	if (!firstIssue) return 'Invalid workspace config schema'
	const path = firstIssue.path.length > 0 ? `${firstIssue.path.join('.')}: ` : ''
	return `${path}${firstIssue.message}`
}

export function parseWorkspaceConfigResult(
	content: string | null | undefined,
): WorkspaceConfigParseResult<WorkspaceConfigFile> {
	if (!content?.trim()) {
		return { ok: false, error: { type: 'missing', message: 'File does not exist' } }
	}

	let json: unknown
	try {
		json = JSON.parse(content)
	} catch (error) {
		return {
			ok: false,
			error: {
				type: 'invalid_json',
				message: error instanceof SyntaxError ? error.message : 'Invalid JSON',
			},
		}
	}

	const result = WorkspaceConfigFileSchema.safeParse(json)
	if (!result.success) {
		return { ok: false, error: { type: 'schema_error', message: formatSchemaError(result.error) } }
	}

	return { ok: true, data: result.data }
}

export function parseWorkspaceConfig(content: string | null | undefined): WorkspaceConfigFile | null {
	const result = parseWorkspaceConfigResult(content)
	return result.ok ? result.data : null
}

export function parseWorkspaceLocalConfigResult(
	content: string | null | undefined,
): WorkspaceConfigParseResult<WorkspaceLocalConfigFile> {
	if (!content?.trim()) {
		return { ok: false, error: { type: 'missing', message: 'File does not exist' } }
	}

	let json: unknown
	try {
		json = JSON.parse(content)
	} catch (error) {
		return {
			ok: false,
			error: {
				type: 'invalid_json',
				message: error instanceof SyntaxError ? error.message : 'Invalid JSON',
			},
		}
	}

	const result = WorkspaceLocalConfigFileSchema.safeParse(json)
	if (!result.success) {
		return { ok: false, error: { type: 'schema_error', message: formatSchemaError(result.error) } }
	}

	return { ok: true, data: result.data }
}

export function parseWorkspaceLocalConfig(content: string | null | undefined): WorkspaceLocalConfigFile | null {
	const result = parseWorkspaceLocalConfigResult(content)
	return result.ok ? result.data : null
}

function mergeRepos(baseRepos: WorkspaceRepoEntry[], localRepos: WorkspaceLocalRepoEntry[]): WorkspaceRepoEntry[] {
	const result = new Map<string, WorkspaceRepoEntry>(baseRepos.map((r) => [r.localPath, { ...r }]))

	for (const localEntry of localRepos) {
		if (localEntry.$patch === 'delete') {
			result.delete(localEntry.localPath)
			continue
		}

		const existing = result.get(localEntry.localPath)
		if (existing) {
			const merged: WorkspaceRepoEntry = { ...existing }
			if (localEntry.description !== undefined) merged.description = localEntry.description
			if (localEntry.sourceRef !== undefined) merged.sourceRef = localEntry.sourceRef
			if (localEntry.branchRemote !== undefined) merged.branchRemote = localEntry.branchRemote
			if (localEntry.setupCommand !== undefined) merged.setupCommand = localEntry.setupCommand
			if (localEntry.primary !== undefined) merged.primary = localEntry.primary
			if (localEntry.copyGlobs !== undefined) {
				merged.copyGlobs = mergeUniqueStrings(existing.copyGlobs, localEntry.copyGlobs)
			}
			result.set(localEntry.localPath, merged)
		} else {
			const { $patch: _patch, ...entryWithoutPatch } = localEntry
			result.set(localEntry.localPath, entryWithoutPatch)
		}
	}

	return Array.from(result.values())
}

function mergeUniqueStrings(...arrays: readonly (readonly string[] | undefined)[]): string[] {
	const result: string[] = []
	const seen = new Set<string>()

	for (const array of arrays) {
		for (const value of array ?? []) {
			if (seen.has(value)) continue
			seen.add(value)
			result.push(value)
		}
	}

	return result
}

export function computeEffectiveConfig(
	repoConfigContent: string | null | undefined,
	localConfigContent: string | null | undefined,
): EffectiveWorkspaceConfig {
	const repoConfig = parseWorkspaceConfig(repoConfigContent)
	const localConfig = parseWorkspaceLocalConfig(localConfigContent)
	return computeEffectiveConfigFromParsed(repoConfig, localConfig)
}

export function computeEffectiveConfigFromParsed(
	repoConfig: WorkspaceConfigFile | null | undefined,
	localConfig: WorkspaceLocalConfigFile | null | undefined,
): EffectiveWorkspaceConfig {
	const isMissingConfig = repoConfig === null && localConfig === null

	const disabled =
		localConfig?.disabled !== undefined
			? localConfig.disabled
			: repoConfig?.disabled !== undefined
				? repoConfig.disabled
				: WORKSPACE_CONFIG_DEFAULTS.disabled

	const disabledSource: EffectiveWorkspaceConfig['disabledSource'] =
		localConfig?.disabled !== undefined
			? 'workspace.local.json'
			: repoConfig?.disabled !== undefined
				? 'workspace.json'
				: 'default'

	const setupBlocksFirstSession =
		localConfig?.setupBlocksFirstSession ??
		repoConfig?.setupBlocksFirstSession ??
		WORKSPACE_CONFIG_DEFAULTS.setupBlocksFirstSession

	const pathTemplate = localConfig?.pathTemplate ?? repoConfig?.pathTemplate ?? WORKSPACE_CONFIG_DEFAULTS.pathTemplate

	const branchTemplate =
		localConfig?.branchTemplate ?? repoConfig?.branchTemplate ?? WORKSPACE_CONFIG_DEFAULTS.branchTemplate

	const sourceRef = localConfig?.sourceRef ?? repoConfig?.sourceRef ?? WORKSPACE_CONFIG_DEFAULTS.sourceRef
	const branchRemote = localConfig?.branchRemote ?? repoConfig?.branchRemote

	const setupCommand = localConfig?.setupCommand ?? repoConfig?.setupCommand ?? WORKSPACE_CONFIG_DEFAULTS.setupCommand

	const copyGlobs = mergeUniqueStrings(
		WORKSPACE_CONFIG_DEFAULTS.copyGlobs,
		repoConfig?.copyGlobs,
		localConfig?.copyGlobs,
	)

	const baseRepos: WorkspaceRepoEntry[] =
		repoConfig?.repos !== undefined ? repoConfig.repos : [DEFAULT_SINGLE_REPO_ENTRY]

	const mergedRepos = localConfig?.repos ? mergeRepos(baseRepos, localConfig.repos) : baseRepos

	const repos: EffectiveRepoEntry[] = mergedRepos.map((repo) => ({
		localPath: repo.localPath,
		description: repo.description,
		sourceRef: repo.sourceRef ?? sourceRef,
		branchRemote: repo.branchRemote ?? branchRemote,
		setupCommand: repo.setupCommand ?? setupCommand,
		copyGlobs: mergeUniqueStrings(copyGlobs, repo.copyGlobs),
		primary: mergedRepos.length === 1 ? true : (repo.primary ?? false),
	}))

	return {
		disabled,
		disabledSource,
		setupBlocksFirstSession,
		pathTemplate,
		branchTemplate,
		sourceRef,
		branchRemote,
		setupCommand,
		copyGlobs,
		repos,
		isMissingConfig,
	}
}

export function interpolateTemplate(template: string, variables: { TASKSLUG?: string; REPOBASENAME?: string }): string {
	let result = template
	if (variables.TASKSLUG !== undefined) {
		result = result.replace(/\{\{\s*TASKSLUG\s*\}\}/g, variables.TASKSLUG)
	}
	if (variables.REPOBASENAME !== undefined) {
		result = result.replace(/\{\{\s*REPOBASENAME\s*\}\}/g, variables.REPOBASENAME)
	}
	return result
}

export function repoBasename(localPath: string, selectedDirectory?: string): string {
	if (localPath === '.') {
		if (!selectedDirectory) return 'repo'
		const parts = selectedDirectory.replace(/\/+$/, '').split('/')
		return parts[parts.length - 1] || 'repo'
	}
	const parts = localPath.replace(/\/+$/, '').split('/')
	return parts[parts.length - 1] || localPath
}

export function generateRepoConfigPreview(
	formValues: {
		disabled?: boolean
		pathTemplate?: string
		branchTemplate?: string
		setupBlocksFirstSession?: boolean
		sourceRef?: string
		branchRemote?: string
		setupCommand?: string
		copyGlobs?: string[]
	},
	existingConfig: WorkspaceConfigFile | null,
): string {
	const repos = existingConfig?.repos ?? [DEFAULT_SINGLE_REPO_ENTRY]

	const preview: WorkspaceConfigFile = {
		disabled: formValues.disabled ?? false,
		setupBlocksFirstSession:
			formValues.setupBlocksFirstSession ?? WORKSPACE_CONFIG_DEFAULTS.setupBlocksFirstSession,
		pathTemplate: formValues.pathTemplate ?? WORKSPACE_CONFIG_DEFAULTS.pathTemplate,
		branchTemplate: formValues.branchTemplate ?? WORKSPACE_CONFIG_DEFAULTS.branchTemplate,
		sourceRef: formValues.sourceRef ?? WORKSPACE_CONFIG_DEFAULTS.sourceRef,
		branchRemote: formValues.branchRemote ?? existingConfig?.branchRemote,
		setupCommand: formValues.setupCommand ?? WORKSPACE_CONFIG_DEFAULTS.setupCommand,
		copyGlobs: formValues.copyGlobs ?? [...WORKSPACE_CONFIG_DEFAULTS.copyGlobs],
		repos,
	}

	return JSON.stringify(preview, null, 2)
}

export function generateLocalConfigPreview(formValues: {
	disabled?: boolean
	pathTemplate?: string
	branchTemplate?: string
	setupBlocksFirstSession?: boolean
	sourceRef?: string
	branchRemote?: string
	setupCommand?: string
	copyGlobs?: string[]
}): string {
	const preview: WorkspaceLocalConfigFile = {}

	if (formValues.disabled !== undefined) preview.disabled = formValues.disabled
	if (formValues.setupBlocksFirstSession !== undefined) {
		preview.setupBlocksFirstSession = formValues.setupBlocksFirstSession
	}
	if (formValues.pathTemplate?.trim()) preview.pathTemplate = formValues.pathTemplate.trim()
	if (formValues.branchTemplate?.trim()) preview.branchTemplate = formValues.branchTemplate.trim()
	if (formValues.sourceRef?.trim()) preview.sourceRef = formValues.sourceRef.trim()
	if (formValues.branchRemote?.trim()) preview.branchRemote = formValues.branchRemote.trim()
	if (formValues.setupCommand?.trim()) preview.setupCommand = formValues.setupCommand.trim()
	if (formValues.copyGlobs !== undefined && formValues.copyGlobs.length > 0) preview.copyGlobs = formValues.copyGlobs

	return JSON.stringify(preview, null, 2)
}

export interface WorkspaceNowEligibility {
	eligible: boolean
	reason?: string
}

export type WorkspaceNowExecutionMode = 'daemon' | 'form'

export function checkWorkspaceNowEligibility({
	isRemoteHost,
	isTauri,
	config,
	executionMode,
}: {
	isRemoteHost: boolean
	isTauri: boolean
	config: EffectiveWorkspaceConfig | null
	executionMode: WorkspaceNowExecutionMode
}): WorkspaceNowEligibility {
	if (!isTauri) {
		return { eligible: false, reason: 'Worktree setup requires the desktop app' }
	}

	if (isRemoteHost && executionMode !== 'daemon') {
		return { eligible: false, reason: 'Worktree setup on a remote host requires daemon-driven setup' }
	}

	if (config === null) {
		return { eligible: false, reason: 'Worktree config not yet loaded' }
	}

	if (config.isMissingConfig) {
		return {
			eligible: false,
			reason: 'Worktree config is required to use "Now". Configure it to continue.',
		}
	}

	if (config.disabled) {
		return {
			eligible: false,
			reason: `Worktree setup is disabled in ${config.disabledSource}. Enable it to use "Now".`,
		}
	}

	return { eligible: true }
}

export const LARGE_WORKSPACE_REPO_THRESHOLD = 5

export function isLargeWorkspace(config: EffectiveWorkspaceConfig): boolean {
	return config.repos.length > LARGE_WORKSPACE_REPO_THRESHOLD
}
