// GitHub owner/repo is case-insensitive, so commits joined to pull_requests.repo_full_name must agree on casing.
export function normalizeRepoFullName(repoFullName: string | undefined): string | undefined {
	return repoFullName?.toLowerCase()
}
