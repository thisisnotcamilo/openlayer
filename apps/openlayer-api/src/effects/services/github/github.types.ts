import type { PullRequestMutation } from '@openlayer/openlayer-api-contract/api/integrations/github/pull-requests/mutate'
import type { Effect } from 'effect'
import type { HttpClient } from 'effect/http/HttpClient'

import type { PostgresDb } from '../postgres/postgres-db.service'
import type { PrStatusStream } from '../pr-status-stream/pr-status-stream.service'
import type { S3 } from '../s3/s3.service'
import type {
	GitHubConnectionNotFoundError,
	GitHubDisconnectFailedError,
	GitHubInstallationSuspendedError,
	GitHubIntegrationDisabledError,
	GitHubInstallStateInvalidError,
	GitHubIntegrationUnavailableError,
	GitHubIssueInputInvalidError,
	GitHubIssueNotFoundError,
	GitHubMissingPermissionsError,
	GitHubRepositoryAccessBlockedError,
	GitHubPullRequestMutationRejectedError,
	GitHubPullRequestNotFoundError,
	GitHubRepositoryNotAccessibleError,
	GitHubTaskNotFoundError,
	GitHubWebhookMalformedRequestError,
	GitHubWebhookSignatureInvalidError,
} from './github.errors'
import type { GitHubIssuePreview } from './github.issue-import'
import type { GitHubCapabilities } from './github.permissions'
import type { GitHubInstallationPermissions, GitHubRepository, GitHubTextTicketArtifactBundle } from './github.schema'
import type { GitHubWebhookEvent } from './github.webhooks'
import type { FetchedPullRequest } from './pull-requests/github-api'

export interface GitHubConnection {
	readonly id: string
	readonly accountId: string
	readonly accountLogin: string
	readonly accountType: 'Organization' | 'User'
	readonly repositorySelection: 'all' | 'selected'
	readonly repositoryCount: number
	readonly permissions: GitHubInstallationPermissions
	readonly status: 'active' | 'suspended'
	readonly needsReauth: boolean
	readonly suspendedAt: number | null
	readonly suspendedByLogin: string | null
	readonly managementUrl: string
	readonly capabilities: GitHubCapabilities
	readonly lastReconciledAt: number
}

export interface GitHubConnections {
	readonly enabled: boolean
	readonly connections: ReadonlyArray<GitHubConnection>
}

interface GitHubInstallUrl {
	readonly url: string
	readonly expiresAt: number
}

export interface GitHubInstallationCompletion {
	readonly result: 'connected' | 'unclaimed'
	readonly connectionId?: string
}

interface GitHubDisconnectResult {
	readonly success: true
}

type GitHubApiOperationServices = PostgresDb | HttpClient

export interface GitHubServiceShape {
	readonly configured: boolean
	readonly createInstallUrl: (input: {
		readonly requestedByUserId: string
		readonly repairConnectionId?: string
	}) => Effect.Effect<GitHubInstallUrl, GitHubConnectionNotFoundError | GitHubIntegrationUnavailableError, PostgresDb>
	readonly completeInstallation: (input: {
		readonly installationId: string
		readonly state?: string
	}) => Effect.Effect<
		GitHubInstallationCompletion,
		GitHubInstallStateInvalidError | GitHubIntegrationUnavailableError,
		GitHubApiOperationServices
	>
	readonly listConnections: () => Effect.Effect<GitHubConnections, GitHubIntegrationUnavailableError, PostgresDb>
	readonly getConnection: (input: {
		readonly connectionId: string
	}) => Effect.Effect<GitHubConnection, GitHubConnectionNotFoundError | GitHubIntegrationUnavailableError, PostgresDb>
	readonly listRepositories: (input: {
		readonly connectionId: string
	}) => Effect.Effect<
		ReadonlyArray<GitHubRepository>,
		GitHubConnectionNotFoundError | GitHubIntegrationUnavailableError,
		PostgresDb
	>
	readonly getIssuePreview: (input: {
		readonly connectionId: string
		readonly repositoryId: string
		readonly issueInput: string
	}) => Effect.Effect<
		GitHubIssuePreview,
		| GitHubConnectionNotFoundError
		| GitHubRepositoryNotAccessibleError
		| GitHubIntegrationDisabledError
		| GitHubInstallationSuspendedError
		| GitHubMissingPermissionsError
		| GitHubIssueInputInvalidError
		| GitHubIssueNotFoundError
		| GitHubIntegrationUnavailableError,
		GitHubApiOperationServices
	>
	readonly prepareIssueImport: (input: {
		readonly taskId: string
		readonly importAttemptId: string
		readonly connectionId: string
		readonly repositoryId: string
		readonly issueInput: string
	}) => Effect.Effect<
		GitHubTextTicketArtifactBundle,
		| GitHubConnectionNotFoundError
		| GitHubRepositoryNotAccessibleError
		| GitHubIntegrationDisabledError
		| GitHubInstallationSuspendedError
		| GitHubMissingPermissionsError
		| GitHubIssueInputInvalidError
		| GitHubIssueNotFoundError
		| GitHubIntegrationUnavailableError,
		GitHubApiOperationServices | S3
	>
	readonly syncArtifactBacklink: (input: {
		readonly userId: string
		readonly taskId: string
	}) => Effect.Effect<
		void,
		| GitHubTaskNotFoundError
		| GitHubConnectionNotFoundError
		| GitHubRepositoryNotAccessibleError
		| GitHubIntegrationDisabledError
		| GitHubInstallationSuspendedError
		| GitHubMissingPermissionsError
		| GitHubIssueInputInvalidError
		| GitHubIntegrationUnavailableError,
		GitHubApiOperationServices
	>
	readonly refreshConnection: (input: {
		readonly connectionId: string
	}) => Effect.Effect<
		GitHubConnection,
		GitHubConnectionNotFoundError | GitHubInstallationSuspendedError | GitHubIntegrationUnavailableError,
		GitHubApiOperationServices
	>
	readonly disconnect: (input: {
		readonly connectionId: string
	}) => Effect.Effect<
		GitHubDisconnectResult,
		GitHubConnectionNotFoundError | GitHubDisconnectFailedError | GitHubIntegrationUnavailableError,
		GitHubApiOperationServices
	>
	readonly fetchPullRequest: (input: {
		readonly repoFullName: string
		readonly branch: string
	}) => Effect.Effect<
		FetchedPullRequest | null,
		| GitHubConnectionNotFoundError
		| GitHubRepositoryNotAccessibleError
		| GitHubRepositoryAccessBlockedError
		| GitHubMissingPermissionsError
		| GitHubIntegrationUnavailableError,
		GitHubApiOperationServices
	>
	readonly mutatePullRequest: (input: {
		readonly repoFullName: string
		readonly branch: string
		readonly number: number
		readonly mutation: PullRequestMutation
	}) => Effect.Effect<
		FetchedPullRequest | null,
		| GitHubConnectionNotFoundError
		| GitHubRepositoryNotAccessibleError
		| GitHubMissingPermissionsError
		| GitHubRepositoryAccessBlockedError
		| GitHubPullRequestNotFoundError
		| GitHubPullRequestMutationRejectedError
		| GitHubIntegrationUnavailableError,
		GitHubApiOperationServices
	>
	readonly verifyWebhook: (input: {
		readonly rawBody: string
		readonly headers: Headers
	}) => Effect.Effect<GitHubWebhookEvent, GitHubWebhookSignatureInvalidError | GitHubWebhookMalformedRequestError>
	readonly handleWebhook: (
		event: GitHubWebhookEvent,
	) => Effect.Effect<void, never, GitHubApiOperationServices | PrStatusStream>
}
