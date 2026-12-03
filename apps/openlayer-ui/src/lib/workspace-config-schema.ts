import z from 'zod/v4'

const WorkspaceRepoEntrySchema = z
	.object({
		/** Path to the repo, relative to the selected working directory. "." means the selected repo itself. */
		localPath: z.string().min(1, 'localPath is required'),
		/** Human-readable description shown in UI */
		description: z.string().optional(),
		/** Git ref to create the worktree from. Defaults to the root-level sourceRef. */
		sourceRef: z.string().optional(),
		/** Remote used to publish and track task branches. Inferred from sourceRef when omitted. */
		branchRemote: z.string().min(1).optional(),
		/** Shell command to run after worktree creation and copy-glob copy. */
		setupCommand: z.string().optional(),
		/** Glob patterns for files to copy into the created worktree. Additive with inherited/root copyGlobs. */
		copyGlobs: z.array(z.string()).optional(),
		/**
		 * Marks the default launch / config repo for multi-repo workspaces. At most one.
		 * Sessions launch in the primary repo by default, so its repo-local Claude
		 * settings / MCP configuration governs sessions.
		 */
		primary: z.boolean().optional(),
	})
	.strict()

export type WorkspaceRepoEntry = z.infer<typeof WorkspaceRepoEntrySchema>

/**
 * A repo entry inside a local-override file. Same as above but additionally
 * supports $patch: "delete" to remove the repo from the effective config.
 */
const WorkspaceLocalRepoEntrySchema = WorkspaceRepoEntrySchema.extend({
	$patch: z.literal('delete').optional(),
})

export type WorkspaceLocalRepoEntry = z.infer<typeof WorkspaceLocalRepoEntrySchema>

/**
 * Shared repo workspace.json schema.
 * All fields are optional so partially-written configs still parse.
 */
export const WorkspaceConfigFileSchema = z
	.object({
		/**
		 * When true, workspace setup choices that require worktree creation are
		 * disabled. Effective disabled = root default (false) → workspace.json → workspace.local.json.
		 */
		disabled: z.boolean().optional(),
		/** When true, the first session waits until all workspace setup commands finish. */
		setupBlocksFirstSession: z.boolean().optional(),
		/**
		 * Template for the created worktree path.
		 * Template variables: {{ TASKSLUG }}, {{ REPOBASENAME }}
		 * Default: "~/.openlayer/workspaces/{{ TASKSLUG }}/{{ REPOBASENAME }}"
		 */
		pathTemplate: z.string().optional(),
		/**
		 * Template for the created branch name.
		 * Template variables: {{ TASKSLUG }}
		 * Default: "{{ TASKSLUG }}"
		 */
		branchTemplate: z.string().optional(),
		/**
		 * Default git ref for all repos unless overridden per repo.
		 * Default: "origin/main"
		 */
		sourceRef: z.string().optional(),
		/** Default remote used to publish and track task branches. */
		branchRemote: z.string().min(1).optional(),
		/**
		 * Default setup command to run in each worktree after creation.
		 * Default: "" (no command)
		 */
		setupCommand: z.string().optional(),
		/**
		 * Default glob patterns for files to copy into each worktree.
		 * Uses additive merge semantics when set by workspace.json or workspace.local.json.
		 */
		copyGlobs: z.array(z.string()).optional(),
		/** Repo entries that participate in workspace creation. */
		repos: z.array(WorkspaceRepoEntrySchema).optional(),
	})
	.strict()

export type WorkspaceConfigFile = z.infer<typeof WorkspaceConfigFileSchema>

export const WorkspaceLocalConfigFileSchema = WorkspaceConfigFileSchema.extend({
	repos: z.array(WorkspaceLocalRepoEntrySchema).optional(),
})

export type WorkspaceLocalConfigFile = z.infer<typeof WorkspaceLocalConfigFileSchema>

const EffectiveRepoEntrySchema = z.object({
	localPath: z.string(),
	description: z.string().optional(),
	sourceRef: z.string(),
	branchRemote: z.string().min(1).optional(),
	setupCommand: z.string(),
	copyGlobs: z.array(z.string()),
	primary: z.boolean(),
})

export type EffectiveRepoEntry = z.infer<typeof EffectiveRepoEntrySchema>

const EffectiveWorkspaceConfigSchema = z.object({
	disabled: z.boolean(),
	setupBlocksFirstSession: z.boolean(),
	disabledSource: z.enum(['default', 'workspace.json', 'workspace.local.json']),
	pathTemplate: z.string(),
	branchTemplate: z.string(),
	sourceRef: z.string(),
	branchRemote: z.string().min(1).optional(),
	setupCommand: z.string(),
	copyGlobs: z.array(z.string()),
	repos: z.array(EffectiveRepoEntrySchema),
	isMissingConfig: z.boolean(),
})

export type EffectiveWorkspaceConfig = z.infer<typeof EffectiveWorkspaceConfigSchema>

const WorkspaceConfigReadResultSchema = z.object({
	content: z.string().nullable(),
	exists: z.boolean(),
	isInsideGitRepository: z.boolean().optional(),
	selectedRepository: z
		.object({
			path: z.string(),
			name: z.string(),
			remotes: z.array(z.object({ name: z.string(), url: z.string() })).readonly(),
			defaultRemote: z.string().optional(),
			defaultBranch: z.string(),
			sourceRef: z.string().optional(),
		})
		.optional(),
})

export type WorkspaceConfigReadResult = z.infer<typeof WorkspaceConfigReadResultSchema>

const WorkspaceConfigWriteInputSchema = z.object({
	directory: z.string(),
	target: z.enum(['repo', 'local']),
	content: z.string(),
})

export type WorkspaceConfigWriteInput = z.infer<typeof WorkspaceConfigWriteInputSchema>
