import type { PullRequestMutation } from '@openlayer/openlayer-api-contract/api/integrations/github/pull-requests/mutate'
import { Effect } from 'effect'
import type * as HttpClient from 'effect/http/HttpClient'

import type { PostgresDb } from '../../postgres/postgres-db.service'
import { getOrRefreshGitHubInstallationToken } from '../github.auth'
import {
	type GitHubConnectionNotFoundError,
	GitHubIntegrationUnavailableError,
	GitHubMissingPermissionsError,
	type GitHubProviderAccessBlockedError,
	type GitHubProviderError,
	type GitHubProviderForbiddenError,
	GitHubRepositoryAccessBlockedError,
	type GitHubPullRequestMutationRejectedError,
	type GitHubPullRequestNotFoundError,
	type GitHubRepositoryNotAccessibleError,
} from '../github.errors'
import {
	checkGitHubCapabilities,
	type GitHubCapability,
	missingPermissionNames,
	refusedGitHubCapabilities,
} from '../github.permissions'
import { findConnectionForRepository } from '../github.persistence'
import type { GitHubInstallationPermissions } from '../github.schema'
import { fetchPullRequest } from '../procedures/fetch-pull-request'
import { mutatePullRequestOnGitHub } from '../procedures/mutate-pull-request'
import { type FetchedPullRequest, PULL_REQUEST_PANEL_CAPABILITIES } from './github-api'

export const PULL_REQUEST_WRITE_CAPABILITIES: readonly GitHubCapability[] = [
	'writePullRequests',
	'writeContents',
	...PULL_REQUEST_PANEL_CAPABILITIES,
]

const failRefusedCapabilities = (
	error: GitHubProviderForbiddenError,
	permissions: GitHubInstallationPermissions,
	capabilities: readonly GitHubCapability[],
	attributes: Record<string, string | number>,
) => {
	const refused = refusedGitHubCapabilities(permissions, capabilities)
	return Effect.logWarning('GitHub refused pull request write nodes').pipe(
		Effect.annotateLogs({
			operation: 'mutate_pull_request',
			...attributes,
			refused_paths: error.paths.join(' | '),
			refusal_messages: error.messages,
			declared_permissions: missingPermissionNames(refused),
		}),
		Effect.andThen(
			Effect.fail(new GitHubMissingPermissionsError({ missing: refused, detectedBy: 'github_refusal' })),
		),
	)
}

const captureProviderFailure = (error: GitHubProviderError, attributes: Record<string, string | number>) =>
	Effect.logError('GitHub pull request write failed', error).pipe(
		Effect.annotateLogs({ integration: 'github', operation: 'mutate_pull_request', ...attributes }),
		Effect.andThen(Effect.fail(new GitHubIntegrationUnavailableError({ cause: error }))),
	)

export const mutatePullRequest = (input: {
	readonly repoFullName: string
	readonly branch: string
	readonly number: number
	readonly mutation: PullRequestMutation
	readonly apiBaseUrl: URL
	readonly issuer: string
	readonly signingKey: CryptoKey
}): Effect.Effect<
	FetchedPullRequest | null,
	| GitHubConnectionNotFoundError
	| GitHubRepositoryNotAccessibleError
	| GitHubMissingPermissionsError
	| GitHubRepositoryAccessBlockedError
	| GitHubPullRequestNotFoundError
	| GitHubPullRequestMutationRejectedError
	| GitHubIntegrationUnavailableError,
	PostgresDb | HttpClient.HttpClient
> =>
	Effect.gen(function* () {
		const connection = yield* findConnectionForRepository({
			repoFullName: input.repoFullName,
		})
		const missing = checkGitHubCapabilities(connection.permissions, PULL_REQUEST_WRITE_CAPABILITIES)
		if (missing.length > 0) {
			return yield* Effect.fail(new GitHubMissingPermissionsError({ missing, detectedBy: 'installation_grant' }))
		}
		const installationToken = yield* getOrRefreshGitHubInstallationToken({
			connectionId: connection.id,
			apiBaseUrl: input.apiBaseUrl,
			issuer: input.issuer,
			signingKey: input.signingKey,
		})
		const attributes = {
			repo_full_name: input.repoFullName,
			number: input.number,
			mutation: input.mutation.type,
		}
		// The write is confirmed with a read, and a refusal there is a refusal of what the panel
		// reads; attributed to the write it would say the App lacks write access after the write landed.
		const narrowProviderFailure = (capabilities: readonly GitHubCapability[]) => ({
			GitHubProviderAccessBlockedError: (error: GitHubProviderAccessBlockedError) =>
				Effect.logWarning('GitHub blocked the App from the repository').pipe(
					Effect.annotateLogs({
						operation: 'mutate_pull_request',
						...attributes,
						refusal_messages: error.messages,
					}),
					Effect.andThen(
						Effect.fail(
							new GitHubRepositoryAccessBlockedError({
								repoFullName: input.repoFullName,
								messages: error.messages,
							}),
						),
					),
				),
			GitHubProviderForbiddenError: (error: GitHubProviderForbiddenError) =>
				failRefusedCapabilities(error, connection.permissions, capabilities, attributes),
			GitHubProviderTransportError: (error: GitHubProviderError) => captureProviderFailure(error, attributes),
			GitHubProviderResponseError: (error: GitHubProviderError) => captureProviderFailure(error, attributes),
			GitHubProviderDecodeError: (error: GitHubProviderError) => captureProviderFailure(error, attributes),
		})
		yield* mutatePullRequestOnGitHub({
			apiBaseUrl: input.apiBaseUrl,
			installationToken,
			repoFullName: input.repoFullName,
			branch: input.branch,
			number: input.number,
			mutation: input.mutation,
		}).pipe(Effect.catchTags(narrowProviderFailure(PULL_REQUEST_WRITE_CAPABILITIES)))
		return yield* fetchPullRequest({
			apiBaseUrl: input.apiBaseUrl,
			installationToken,
			repoFullName: input.repoFullName,
			branch: input.branch,
		}).pipe(Effect.catchTags(narrowProviderFailure(PULL_REQUEST_PANEL_CAPABILITIES)))
	}).pipe(
		Effect.withSpan('github.mutate_pull_request', {
			attributes: {
				repo_full_name: input.repoFullName,
				number: input.number,
				mutation: input.mutation.type,
			},
		}),
	)
