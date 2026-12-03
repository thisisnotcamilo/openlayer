import { Data } from 'effect'

import type { GitHubMissingPermissionDetail } from './github.permissions'

export class GitHubProviderTransportError extends Data.TaggedError('GitHubProviderTransportError')<{
	readonly operation: string
	readonly cause: unknown
}> {}

export class GitHubProviderResponseError extends Data.TaggedError('GitHubProviderResponseError')<{
	readonly operation: string
	readonly status: number
	readonly cause?: unknown
}> {}

export class GitHubProviderDecodeError extends Data.TaggedError('GitHubProviderDecodeError')<{
	readonly operation: string
	readonly cause: unknown
}> {}

// GitHub's `errors[]` carried a `FORBIDDEN` naming the denied nodes. Not a member of
// `GitHubProviderError`, so callers that treat a provider failure as an outage do not fold it in.
export class GitHubProviderForbiddenError extends Data.TaggedError('GitHubProviderForbiddenError')<{
	readonly operation: string
	readonly paths: readonly string[]
	readonly messages: string
}> {}

// Every installation holds `metadata:read`, so a `FORBIDDEN` at path `repository` is the
// organization's own policy (an IP allow list or SAML enforcement), not a missing grant.
export class GitHubProviderAccessBlockedError extends Data.TaggedError('GitHubProviderAccessBlockedError')<{
	readonly operation: string
	readonly paths: readonly string[]
	readonly messages: string
}> {}

export type GitHubProviderError = GitHubProviderTransportError | GitHubProviderResponseError | GitHubProviderDecodeError

export class GitHubJwtSigningError extends Data.TaggedError('GitHubJwtSigningError')<{
	readonly cause: unknown
}> {}

export class GitHubInstallStateInvalidError extends Data.TaggedError('GitHubInstallStateInvalidError')<{
	readonly reason: 'invalid_or_expired'
}> {}

export class GitHubConnectionNotFoundError extends Data.TaggedError('GitHubConnectionNotFoundError')<{
	readonly connectionId: string
}> {}

export class GitHubRepositoryNotAccessibleError extends Data.TaggedError('GitHubRepositoryNotAccessibleError')<{
	readonly repositoryId: string
}> {}

export class GitHubIssueInputInvalidError extends Data.TaggedError('GitHubIssueInputInvalidError')<{
	readonly reason: 'invalid_format' | 'repository_mismatch'
}> {}

export class GitHubIssueNotFoundError extends Data.TaggedError('GitHubIssueNotFoundError')<{
	readonly issueNumber: number
}> {}

export class GitHubTaskNotFoundError extends Data.TaggedError('GitHubTaskNotFoundError')<{
	readonly taskId: string
}> {}

export class GitHubPullRequestMutationRejectedError extends Data.TaggedError('GitHubPullRequestMutationRejectedError')<{
	readonly mutation: string
	readonly message: string
}> {}

export class GitHubPullRequestNotFoundError extends Data.TaggedError('GitHubPullRequestNotFoundError')<{
	readonly repoFullName: string
	readonly number: number
}> {}

export class GitHubRepositoryAccessBlockedError extends Data.TaggedError('GitHubRepositoryAccessBlockedError')<{
	readonly repoFullName: string
	readonly messages: string
}> {}

export class GitHubIntegrationDisabledError extends Data.TaggedError('GitHubIntegrationDisabledError')<{}> {}

export class GitHubIntegrationUnavailableError extends Data.TaggedError('GitHubIntegrationUnavailableError')<{
	readonly cause: unknown
}> {}

// GitHub blocks installation access while suspended, but the binding, permissions, and repository
// inventory remain until the suspending party reverses it.
export class GitHubInstallationSuspendedError extends Data.TaggedError('GitHubInstallationSuspendedError')<{
	readonly connectionId: string
	readonly suspendedAt: number | null
	readonly suspendedByLogin: string | null
}> {}

// An installation keeps the grant set it was installed with until an owner accepts a permission
// the App added later, so a `github_refusal` means the persisted grant is stale.
export class GitHubMissingPermissionsError extends Data.TaggedError('GitHubMissingPermissionsError')<{
	readonly missing: readonly GitHubMissingPermissionDetail[]
	readonly detectedBy: 'installation_grant' | 'github_refusal'
}> {}

// Attacker-triggerable, so it is warn-logged, never error-logged.
export class GitHubWebhookSignatureInvalidError extends Data.TaggedError('GitHubWebhookSignatureInvalidError')<{
	readonly reason: string
}> {}

export class GitHubWebhookMalformedRequestError extends Data.TaggedError('GitHubWebhookMalformedRequestError')<{
	readonly reason: string
}> {}

export class GitHubDisconnectFailedError extends Data.TaggedError('GitHubDisconnectFailedError')<{
	readonly connectionId: string
	readonly cause: unknown
}> {}
