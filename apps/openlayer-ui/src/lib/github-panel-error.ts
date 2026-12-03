import { ORPCError } from '@orpc/client'

export const GITHUB_CHECKS_PERMISSION_REQUIRED = 'github_checks_permission_required'

export const GITHUB_PULL_REQUESTS_WRITE_PERMISSION_REQUIRED = 'github_pull_requests_write_permission_required'

export const GITHUB_REPOSITORY_ACCESS_BLOCKED = 'github_repository_access_blocked'

const definedMessage = (error: unknown): string | null =>
	error instanceof ORPCError &&
	error.defined &&
	typeof (error.data as { message?: unknown } | undefined)?.message === 'string'
		? (error.data as { message: string }).message
		: null

export const isGitHubChecksPermissionError = (error: unknown): boolean =>
	error instanceof ORPCError &&
	error.code === 'BAD_REQUEST' &&
	definedMessage(error) === GITHUB_CHECKS_PERMISSION_REQUIRED

export const describeGitHubMutationError = (error: unknown): string => {
	if (error instanceof ORPCError && error.code === 'BAD_REQUEST') {
		const message = definedMessage(error)
		if (message === GITHUB_PULL_REQUESTS_WRITE_PERMISSION_REQUIRED) {
			return 'The GitHub App needs write access to pull requests. An admin can reinstall the GitHub app in settings.'
		}
		if (message === GITHUB_CHECKS_PERMISSION_REQUIRED) {
			return 'The GitHub App needs the Checks permission. Refresh the GitHub connection in settings, then try again.'
		}
		if (message === GITHUB_REPOSITORY_ACCESS_BLOCKED) {
			return "GitHub is blocking the App from this repository. An admin can allow it in the organization's IP allow list or SAML settings."
		}
		if (message) return message
	}
	if (error instanceof ORPCError && error.code === 'FORBIDDEN') {
		return 'Could not change the pull request. Only teammates who can edit this task can merge, close, or update it.'
	}
	if (error instanceof ORPCError && error.code === 'NOT_FOUND') {
		return 'That pull request is no longer available on this branch.'
	}
	return 'GitHub could not be reached. Try again in a moment.'
}
