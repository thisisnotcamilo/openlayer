import type { GitHubInstallationPermissions, GitHubPermissionLevel } from './github.schema'

const PERMISSION_RANK: Record<GitHubPermissionLevel, number> = { read: 1, write: 2 }

export type GitHubPermissionName = 'contents' | 'issues' | 'pull_requests' | 'metadata' | 'checks' | 'statuses'

const GITHUB_CAPABILITY_REQUIREMENTS = {
	listRepositories: { permission: 'metadata', level: 'read' },
	previewIssue: { permission: 'issues', level: 'read' },
	writeBacklink: { permission: 'issues', level: 'write' },
	readContents: { permission: 'contents', level: 'read' },
	writeContents: { permission: 'contents', level: 'write' },
	readPullRequests: { permission: 'pull_requests', level: 'read' },
	writePullRequests: { permission: 'pull_requests', level: 'write' },
	readChecks: { permission: 'checks', level: 'read' },
	readCommitStatuses: { permission: 'statuses', level: 'read' },
} as const

export type GitHubCapability = keyof typeof GITHUB_CAPABILITY_REQUIREMENTS

export type GitHubCapabilities = Record<GitHubCapability, boolean>

export const grantedPermissionLevel = (
	permissions: GitHubInstallationPermissions,
	permission: GitHubPermissionName,
): GitHubPermissionLevel | null => permissions[permission] ?? null

// GitHub App permission levels are hierarchical, so `write` satisfies a `read` requirement.
export const permissionSatisfies = (
	granted: GitHubPermissionLevel | null,
	requiredLevel: GitHubPermissionLevel,
): boolean => granted !== null && PERMISSION_RANK[granted] >= PERMISSION_RANK[requiredLevel]

export const capabilityAvailable = (
	permissions: GitHubInstallationPermissions,
	capability: GitHubCapability,
): boolean => {
	const requirement = GITHUB_CAPABILITY_REQUIREMENTS[capability]
	return permissionSatisfies(grantedPermissionLevel(permissions, requirement.permission), requirement.level)
}

export const deriveGitHubCapabilities = (permissions: GitHubInstallationPermissions): GitHubCapabilities => {
	const capabilities = {} as GitHubCapabilities
	for (const capability of Object.keys(GITHUB_CAPABILITY_REQUIREMENTS) as GitHubCapability[]) {
		capabilities[capability] = capabilityAvailable(permissions, capability)
	}
	return capabilities
}

export interface GitHubMissingPermissionDetail {
	readonly capability: GitHubCapability
	readonly requiredPermission: GitHubPermissionName
	readonly requiredLevel: GitHubPermissionLevel
	readonly grantedLevel: GitHubPermissionLevel | null
}

const capabilityDetail = (
	permissions: GitHubInstallationPermissions,
	capability: GitHubCapability,
): GitHubMissingPermissionDetail => {
	const requirement = GITHUB_CAPABILITY_REQUIREMENTS[capability]
	return {
		capability,
		requiredPermission: requirement.permission,
		requiredLevel: requirement.level,
		grantedLevel: grantedPermissionLevel(permissions, requirement.permission),
	}
}

export const checkGitHubCapability = (
	permissions: GitHubInstallationPermissions,
	capability: GitHubCapability,
): GitHubMissingPermissionDetail | null => {
	const requirement = GITHUB_CAPABILITY_REQUIREMENTS[capability]
	const grantedLevel = grantedPermissionLevel(permissions, requirement.permission)
	if (permissionSatisfies(grantedLevel, requirement.level)) return null
	return capabilityDetail(permissions, capability)
}

export const checkGitHubCapabilities = (
	permissions: GitHubInstallationPermissions,
	capabilities: readonly GitHubCapability[],
): readonly GitHubMissingPermissionDetail[] =>
	capabilities.flatMap((capability) => checkGitHubCapability(permissions, capability) ?? [])

// GitHub's refusal does not say which of the document's capabilities it withheld, so the whole
// declared set is reported.
export const refusedGitHubCapabilities = (
	permissions: GitHubInstallationPermissions,
	capabilities: readonly GitHubCapability[],
): readonly GitHubMissingPermissionDetail[] =>
	capabilities.map((capability) => capabilityDetail(permissions, capability))

export const missingPermissionNames = (missing: readonly GitHubMissingPermissionDetail[]): string =>
	[...new Set(missing.map((detail) => `${detail.requiredPermission}:${detail.requiredLevel}`))].join(', ')
