import type { PrStatusKey } from '@openlayer/streams/pr-status'
import { Config, Context, Data, Duration, Effect, type Fiber, Layer, Redacted } from 'effect'
import type { HttpClient } from 'effect/http/HttpClient'
import { importPKCS8 } from 'jose'

import { safeSignatureEqual } from '../../../lib/safe-signature-equal'
import { layerWhenConfigured } from '../../layer-when-configured'
import type { PostgresDb } from '../postgres/postgres-db.service'
import { PrStatusStream } from '../pr-status-stream/pr-status-stream.service'
import { getOrRefreshGitHubInstallationToken, signGitHubAppJwt } from './github.auth'
import { syncGitHubArtifactBacklink } from './github.backlink'
import {
	GitHubDisconnectFailedError,
	GitHubInstallationSuspendedError,
	GitHubIntegrationUnavailableError,
	GitHubMissingPermissionsError,
	type GitHubProviderAccessBlockedError,
	type GitHubProviderError,
	type GitHubProviderForbiddenError,
	GitHubRepositoryAccessBlockedError,
	GitHubWebhookSignatureInvalidError,
} from './github.errors'
import { completeGitHubInstallation, reconcileInstallation } from './github.installation'
import { getGitHubIssuePreview, prepareGitHubIssueImport } from './github.issue-import'
import { checkGitHubCapabilities, missingPermissionNames, refusedGitHubCapabilities } from './github.permissions'
import {
	createGitHubInstallState,
	deleteGitHubConnectionAfterConfirm,
	findConnectionForRepository,
	findGitHubConnectionByInstallationId,
	getGitHubConnection,
	listGitHubConnections,
	listGitHubRepositories,
	loadGitHubTokenState,
	recordGitHubInstallationSuspension,
	terminalDeleteGitHubInstallation,
} from './github.persistence'
import type { GitHubServiceShape } from './github.types'
import {
	computeGitHubSignature,
	type GitHubPrChangedWebhookEvent,
	type GitHubPrChecksChangedWebhookEvent,
	parseGitHubWebhookEvent,
	webhookLogFields,
} from './github.webhooks'
import { deleteInstallation } from './procedures/delete-installation'
import { fetchPullRequest } from './procedures/fetch-pull-request'
import { headCommitSessionId, PULL_REQUEST_PANEL_CAPABILITIES, toPullRequestRow } from './pull-requests/github-api'
import { mutatePullRequest } from './pull-requests/mutation'
import { findPullRequestsForBranches, recordPullRequest, selectPullRequestForBranch } from './pull-requests/persistence'

// A push resets GitHub's merge state, and arming or disarming auto-merge is not in the delivery's
// row, so after these actions only the panel query can say how the pull request merges.
const MERGE_STATE_REFRESH_ACTIONS: ReadonlySet<string> = new Set([
	'synchronize',
	'auto_merge_enabled',
	'auto_merge_disabled',
])

/** Long enough for GitHub to have settled its merge state after the event that scheduled it. */
const DEFAULT_MERGE_STATE_REFRESH_DELAY_MS = 15_000

interface PullRequestBranchEvent {
	readonly installationId: string
	readonly repoFullName: string
	readonly branch: string
}

const branchEventKey = (event: PullRequestBranchEvent) =>
	`${event.installationId}:${event.repoFullName.toLowerCase()}:${event.branch}`

export class GitHubPrivateKeyImportError extends Data.TaggedError('GitHubPrivateKeyImportError')<{
	readonly configurationKey: 'GITHUB_APP_PRIVATE_KEY'
}> {}

export class GitHubService extends Context.Service<GitHubService, GitHubServiceShape>()('GitHubService') {}

const importGitHubAppPrivateKey = (privateKey: Redacted.Redacted<string>) =>
	Effect.tryPromise({
		try: () => importPKCS8(Redacted.value(privateKey), 'RS256'),
		catch: () =>
			new GitHubPrivateKeyImportError({
				configurationKey: 'GITHUB_APP_PRIVATE_KEY',
			}),
	})

const captureDisconnectFailure = (error: GitHubProviderError, connectionId: string) =>
	Effect.logError('GitHub disconnect provider call failed', error).pipe(
		Effect.annotateLogs({ integration: 'github', operation: 'disconnect', connection_id: connectionId }),
	)

const isActiveInstallation = (installationId: string) =>
	findGitHubConnectionByInstallationId(installationId).pipe(
		Effect.map((connection) => connection?.installation_status === 'active'),
	)

const publishCheckRows = (event: GitHubPrChecksChangedWebhookEvent) =>
	Effect.gen(function* () {
		const stream = yield* PrStatusStream
		if (!(yield* isActiveInstallation(event.installationId))) return
		const key: PrStatusKey = { repoFullName: event.repoFullName, branch: event.branch }
		yield* stream.publishChecks(key, event.checks)
	}).pipe(
		Effect.withSpan('github.publish_check_rows', {
			attributes: { repo_full_name: event.repoFullName, branch: event.branch, check_count: event.checks.length },
		}),
	)

// Every branch in a covered repository reports its checks, so without this a push to a branch
// with no open pull request would still cost a query against the installation's hourly budget.
const settlesAnOpenPullRequest = (event: GitHubPrChecksChangedWebhookEvent) =>
	Effect.gen(function* () {
		if (!event.checks.some((check) => check.status === 'COMPLETED')) return false
		if (!(yield* isActiveInstallation(event.installationId))) return false
		const key = { repoFullName: event.repoFullName, branch: event.branch }
		const records = yield* findPullRequestsForBranches({ keys: [key] })
		return selectPullRequestForBranch(records, key)?.state === 'open'
	}).pipe(
		Effect.catchTag('GitHubIntegrationUnavailableError', () => Effect.succeed(false)),
		Effect.withSpan('github.settles_an_open_pull_request', {
			attributes: { repo_full_name: event.repoFullName, branch: event.branch },
		}),
	)

// A delivery lacks the review decision and may lack `mergeable`, so the stream gets the stored
// row, which keeps what earlier sources knew, rather than the delivery's own view.
const recordPullRequestDelivery = (event: GitHubPrChangedWebhookEvent) =>
	Effect.gen(function* () {
		const stream = yield* PrStatusStream
		if (!(yield* isActiveInstallation(event.installationId))) return null
		const recorded = yield* recordPullRequest({
			repoFullName: event.repoFullName,
			row: event.pullRequest,
			source: 'webhook',
			author: event.author,
			timestamps: event.timestamps,
		})
		const key: PrStatusKey = { repoFullName: event.repoFullName, branch: event.branch }
		yield* stream.publishPullRequest(key, recorded.panelRow)
		return recorded
	}).pipe(
		Effect.withSpan('github.record_pull_request_delivery', {
			attributes: { repo_full_name: event.repoFullName, branch: event.branch, number: event.pullRequest.number },
		}),
	)

const GitHubServiceConfiguredLive = Layer.effect(
	GitHubService,
	Effect.gen(function* () {
		const appId = yield* Config.String('GITHUB_APP_ID')
		const clientId = yield* Config.String('GITHUB_APP_CLIENT_ID')
		const appSlug = yield* Config.String('GITHUB_APP_SLUG')
		const apiBaseUrl = yield* Config.URL('GITHUB_API_BASE_URL').pipe(
			Config.withDefault(new URL('https://api.github.com')),
		)
		const privateKey = yield* Config.Redacted('GITHUB_APP_PRIVATE_KEY')
		const webhookSecret = yield* Config.Redacted('GITHUB_APP_WEBHOOK_SECRET')
		const appOrigin = yield* Config.URL('APP_ORIGIN')
		const mergeStateRefreshDelay = yield* Config.Number('GITHUB_MERGE_STATE_REFRESH_DELAY_MS').pipe(
			Config.withDefault(DEFAULT_MERGE_STATE_REFRESH_DELAY_MS),
			Config.map(Duration.millis),
		)
		const signingKey = yield* importGitHubAppPrivateKey(privateKey)
		const scope = yield* Effect.scope
		const pendingRefreshes = new Map<string, Fiber.Fiber<void>>()

		void appId

		const fetchPanelPullRequest: GitHubServiceShape['fetchPullRequest'] = ({ repoFullName, branch }) =>
			Effect.gen(function* () {
				const connection = yield* findConnectionForRepository({ repoFullName })
				const missing = checkGitHubCapabilities(connection.permissions, PULL_REQUEST_PANEL_CAPABILITIES)
				if (missing.length > 0) {
					return yield* Effect.fail(
						new GitHubMissingPermissionsError({ missing, detectedBy: 'installation_grant' }),
					)
				}
				const installationToken = yield* getOrRefreshGitHubInstallationToken({
					connectionId: connection.id,
					apiBaseUrl,
					issuer: clientId,
					signingKey,
				})
				const capturePanelFailure = (error: GitHubProviderError) =>
					Effect.logError('GitHub pull request provider operation failed', error).pipe(
						Effect.annotateLogs({
							integration: 'github',
							operation: 'fetch_pull_request',
							repo_full_name: repoFullName,
							branch,
						}),
						Effect.andThen(Effect.fail(new GitHubIntegrationUnavailableError({ cause: error }))),
					)
				return yield* fetchPullRequest({
					apiBaseUrl,
					installationToken,
					repoFullName,
					branch,
				}).pipe(
					Effect.catchTags({
						GitHubProviderAccessBlockedError: (error: GitHubProviderAccessBlockedError) =>
							Effect.logWarning('GitHub blocked the App from the repository').pipe(
								Effect.annotateLogs({
									operation: 'fetch_pull_request',
									repo_full_name: repoFullName,
									branch,
									connection_id: connection.id,
									refusal_messages: error.messages,
								}),
								Effect.andThen(
									Effect.fail(
										new GitHubRepositoryAccessBlockedError({
											repoFullName,
											messages: error.messages,
										}),
									),
								),
							),
						GitHubProviderForbiddenError: (error: GitHubProviderForbiddenError) => {
							const refused = refusedGitHubCapabilities(
								connection.permissions,
								PULL_REQUEST_PANEL_CAPABILITIES,
							)
							return Effect.logWarning('GitHub refused pull request panel nodes').pipe(
								Effect.annotateLogs({
									operation: 'fetch_pull_request',
									repo_full_name: repoFullName,
									branch,
									connection_id: connection.id,
									refused_paths: error.paths.join(' | '),
									refusal_messages: error.messages,
									declared_permissions: missingPermissionNames(refused),
								}),
								Effect.andThen(
									Effect.fail(
										new GitHubMissingPermissionsError({
											missing: refused,
											detectedBy: 'github_refusal',
										}),
									),
								),
							)
						},
						GitHubProviderTransportError: capturePanelFailure,
						GitHubProviderResponseError: capturePanelFailure,
						GitHubProviderDecodeError: capturePanelFailure,
					}),
				)
			}).pipe(
				Effect.withSpan('github.fetch_pull_request', {
					attributes: {
						repo_full_name: repoFullName,
						branch,
					},
				}),
			)

		const refreshPullRequest = (event: PullRequestBranchEvent) =>
			Effect.gen(function* () {
				const stream = yield* PrStatusStream
				if (!(yield* isActiveInstallation(event.installationId))) return
				const fetched = yield* fetchPanelPullRequest({
					repoFullName: event.repoFullName,
					branch: event.branch,
				})
				if (fetched === null) return
				const recorded = yield* recordPullRequest({
					repoFullName: event.repoFullName,
					row: toPullRequestRow({ repoFullName: event.repoFullName, branch: event.branch, ...fetched }),
					source: 'app',
					trailerSessionId: headCommitSessionId(fetched.wire),
				})
				const key: PrStatusKey = { repoFullName: event.repoFullName, branch: event.branch }
				yield* stream.publishPullRequest(key, recorded.panelRow)
			}).pipe(
				Effect.catchTags({
					GitHubMissingPermissionsError: () => Effect.void,
					GitHubRepositoryAccessBlockedError: () => Effect.void,
				}),
				Effect.withSpan('github.refresh_pull_request', {
					attributes: { repo_full_name: event.repoFullName, branch: event.branch },
				}),
			)

		// A push is followed by a burst of check completions, and GitHub settles its merge state a
		// moment after each; one refresh a little after the first event covers the burst.
		const scheduleMergeStateRefresh = (event: PullRequestBranchEvent) =>
			Effect.gen(function* () {
				const id = branchEventKey(event)
				if (pendingRefreshes.has(id)) return
				const context = yield* Effect.context<PostgresDb | HttpClient | PrStatusStream>()
				const fiber = yield* Effect.forkIn(
					Effect.sleep(mergeStateRefreshDelay).pipe(
						Effect.andThen(refreshPullRequest(event)),
						Effect.catchCause((cause) =>
							Effect.logError('GitHub merge state refresh failed', cause).pipe(
								Effect.annotateLogs({
									integration: 'github',
									operation: 'merge_state_refresh',
									repo_full_name: event.repoFullName,
									branch: event.branch,
								}),
								Effect.asVoid,
							),
						),
						Effect.ensuring(Effect.sync(() => pendingRefreshes.delete(id))),
						Effect.provideContext(context),
					),
					scope,
				)
				pendingRefreshes.set(id, fiber)
			})

		return GitHubService.of({
			configured: true,
			createInstallUrl: ({ requestedByUserId, repairConnectionId }) => {
				const installStateInput: {
					requestedByUserId: string
					repairConnectionId?: string
				} = {
					requestedByUserId,
				}
				if (repairConnectionId) installStateInput.repairConnectionId = repairConnectionId
				return createGitHubInstallState(installStateInput).pipe(
					Effect.map(({ state, expiresAt }) => {
						const installUrl = new URL(
							`https://github.com/apps/${encodeURIComponent(appSlug)}/installations/new`,
						)
						installUrl.searchParams.set('state', state)
						return { url: installUrl.toString(), expiresAt }
					}),
					Effect.withSpan('github.create_install_url'),
				)
			},
			completeInstallation: ({ installationId, state }) => {
				const completionInput: {
					installationId: string
					state?: string
					apiBaseUrl: URL
					issuer: string
					signingKey: CryptoKey
				} = {
					installationId,
					apiBaseUrl,
					issuer: clientId,
					signingKey,
				}
				if (state) completionInput.state = state
				return completeGitHubInstallation(completionInput)
			},
			listConnections: () => listGitHubConnections().pipe(Effect.withSpan('github.list_connections')),
			getConnection: ({ connectionId }) =>
				getGitHubConnection({ connectionId }).pipe(
					Effect.withSpan('github.get_connection', {
						attributes: { connection_id: connectionId },
					}),
				),
			listRepositories: ({ connectionId }) =>
				listGitHubRepositories({ connectionId }).pipe(
					Effect.withSpan('github.list_repositories', {
						attributes: { connection_id: connectionId },
					}),
				),
			getIssuePreview: ({ connectionId, repositoryId, issueInput }) =>
				getGitHubIssuePreview({
					connectionId,
					repositoryId,
					issueInput,
					apiBaseUrl,
					issuer: clientId,
					signingKey,
				}),
			prepareIssueImport: ({ taskId, importAttemptId, connectionId, repositoryId, issueInput }) =>
				prepareGitHubIssueImport({
					taskId,
					importAttemptId,
					connectionId,
					repositoryId,
					issueInput,
					apiBaseUrl,
					issuer: clientId,
					signingKey,
				}),
			syncArtifactBacklink: ({ userId, taskId }) =>
				syncGitHubArtifactBacklink({
					userId,
					taskId,
					appOrigin: appOrigin.origin,
					apiBaseUrl,
					issuer: clientId,
					signingKey,
				}),
			refreshConnection: ({ connectionId }) =>
				Effect.gen(function* () {
					const connection = yield* loadGitHubTokenState({ connectionId })
					// A suspended installation blocks refresh with zero provider requests: GitHub
					// cannot mint its token, and reconnecting does not fix a suspension.
					if (connection.installation_status === 'suspended') {
						return yield* Effect.fail(
							new GitHubInstallationSuspendedError({
								connectionId,
								suspendedAt: connection.suspended_at !== null ? Number(connection.suspended_at) : null,
								suspendedByLogin: connection.suspended_by_login,
							}),
						)
					}
					yield* reconcileInstallation({
						installationId: connection.installation_id,
						apiBaseUrl,
						issuer: clientId,
						signingKey,
					})
					return yield* getGitHubConnection({ connectionId })
				}).pipe(
					Effect.withSpan('github.refresh_connection', {
						attributes: { connection_id: connectionId },
					}),
				),
			disconnect: ({ connectionId }) =>
				Effect.gen(function* () {
					const connection = yield* loadGitHubTokenState({ connectionId })
					const appJwt = yield* signGitHubAppJwt({ issuer: clientId, signingKey }).pipe(
						Effect.mapError((cause) => new GitHubIntegrationUnavailableError({ cause })),
					)
					// GitHub confirms the uninstall (204 deleted or 404 already gone) before any local
					// row is removed; a provider failure preserves local state for a retry.
					yield* deleteInstallation({
						apiBaseUrl,
						installationId: connection.installation_id,
						appJwt,
					}).pipe(
						Effect.tapError((error) => captureDisconnectFailure(error, connectionId)),
						Effect.mapError((cause) => new GitHubDisconnectFailedError({ connectionId, cause })),
					)
					yield* deleteGitHubConnectionAfterConfirm({ connectionId })
					return { success: true as const }
				}).pipe(
					Effect.withSpan('github.disconnect', {
						attributes: { connection_id: connectionId },
					}),
				),
			fetchPullRequest: fetchPanelPullRequest,
			mutatePullRequest: ({ repoFullName, branch, number, mutation }) =>
				mutatePullRequest({
					repoFullName,
					branch,
					number,
					mutation,
					apiBaseUrl,
					issuer: clientId,
					signingKey,
				}),
			verifyWebhook: ({ rawBody, headers }) =>
				Effect.gen(function* () {
					const providedSignature = headers.get('X-Hub-Signature-256')
					const eventType = headers.get('X-GitHub-Event')
					const deliveryId = headers.get('X-GitHub-Delivery')
					if (!providedSignature) {
						return yield* Effect.fail(
							new GitHubWebhookSignatureInvalidError({ reason: 'missing_signature_header' }),
						)
					}
					const expectedSignature = computeGitHubSignature({
						webhookSecret: Redacted.value(webhookSecret),
						rawBody,
					})
					if (!safeSignatureEqual(expectedSignature, providedSignature)) {
						return yield* Effect.fail(
							new GitHubWebhookSignatureInvalidError({ reason: 'signature_mismatch' }),
						)
					}
					return yield* parseGitHubWebhookEvent({ rawBody, eventType, deliveryId })
				}).pipe(
					Effect.tap((event) => Effect.annotateCurrentSpan({ event_type: event.type })),
					Effect.withSpan('github.verify_webhook'),
				),
			handleWebhook: (event) =>
				Effect.gen(function* () {
					switch (event.type) {
						case 'reconcile':
							yield* reconcileInstallation({
								installationId: event.installationId,
								apiBaseUrl,
								issuer: clientId,
								signingKey,
							}).pipe(Effect.asVoid)
							return
						case 'suspend':
							yield* recordGitHubInstallationSuspension({
								installationId: event.installationId,
								suspendedAt: event.suspendedAt,
								suspendedById: event.suspendedById,
								suspendedByLogin: event.suspendedByLogin,
							}).pipe(Effect.asVoid)
							return
						case 'delete':
							yield* terminalDeleteGitHubInstallation(event.installationId).pipe(Effect.asVoid)
							return
						case 'pr_checks_changed':
							yield* publishCheckRows(event)
							if (yield* settlesAnOpenPullRequest(event)) yield* scheduleMergeStateRefresh(event)
							return
						case 'pr_changed': {
							const recorded = yield* recordPullRequestDelivery(event)
							const isOpen = event.pullRequest.state === 'open'
							// The delivery has no commit message, so only the panel query can read the
							// head commit's trailer for a pull request no session observed the branch of.
							const needsTrailer = event.action === 'opened' && recorded?.hasOwner === false
							if (isOpen && (MERGE_STATE_REFRESH_ACTIONS.has(event.action) || needsTrailer)) {
								yield* scheduleMergeStateRefresh(event)
							}
							return
						}
						case 'pr_reviewed':
							yield* refreshPullRequest(event)
							return
						case 'ignored':
							return
					}
				}).pipe(
					Effect.tap(() =>
						Effect.logInfo('GitHub webhook handled').pipe(Effect.annotateLogs(webhookLogFields(event))),
					),
					Effect.catchCause((cause) =>
						Effect.logError('GitHub webhook handling failed', cause).pipe(
							Effect.annotateLogs({
								integration: 'github',
								error_type: 'github_webhook_processing',
								...webhookLogFields(event),
							}),
						),
					),
					Effect.withSpan('github.handle_webhook', { attributes: { event_type: event.type } }),
				),
		})
	}),
)

const gitHubNotConfigured = () =>
	Effect.fail(new GitHubIntegrationUnavailableError({ cause: 'The GitHub App is not configured on this server' }))

export const GitHubServiceDisabled = Layer.succeed(GitHubService, {
	configured: false,
	createInstallUrl: gitHubNotConfigured,
	completeInstallation: gitHubNotConfigured,
	listConnections: () => Effect.succeed({ enabled: false, connections: [] }),
	getConnection: gitHubNotConfigured,
	listRepositories: gitHubNotConfigured,
	getIssuePreview: gitHubNotConfigured,
	prepareIssueImport: gitHubNotConfigured,
	syncArtifactBacklink: gitHubNotConfigured,
	refreshConnection: gitHubNotConfigured,
	disconnect: gitHubNotConfigured,
	fetchPullRequest: gitHubNotConfigured,
	mutatePullRequest: gitHubNotConfigured,
	verifyWebhook: () =>
		Effect.fail(new GitHubWebhookSignatureInvalidError({ reason: 'GitHub App is not configured on this server' })),
	handleWebhook: () => Effect.void,
})

export const GitHubServiceLive = layerWhenConfigured(
	'GITHUB_APP_ID',
	GitHubServiceConfiguredLive,
	GitHubServiceDisabled,
)
