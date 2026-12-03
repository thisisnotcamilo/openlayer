type V2IssueSource = 'inline' | 'linear' | 'github'
type V2Workflow = 'rpi' | 'outline_only' | 'prd_tdd' | 'oneshot' | 'freeform'
type V2WorkspaceTiming = 'now' | 'later' | 'never'

interface RepoExclusions {
	repoLocalPaths: string[]
	excludedLocalPaths: string[]
}

export interface DirectoryAxisPreferences {
	issueSource: V2IssueSource
	workflow: V2Workflow
	workspaceTiming: V2WorkspaceTiming
	repoExclusions?: RepoExclusions
}

/**
 * Tilde expansion and symlink resolution are intentionally not performed, so the key stays stable
 * across shell expansions without a native roundtrip.
 */
function normalizeDirectoryForKey(directory: string): string {
	const trimmed = directory.trim()
	if (!trimmed || trimmed === '/') return trimmed
	return trimmed.replace(/\/+$/, '')
}

export function buildDirectoryPreferenceKey(hostId: string, directory: string): string {
	const normalizedDir = normalizeDirectoryForKey(directory)
	return `v2-task-prefs:${hostId}:${normalizedDir}`
}
