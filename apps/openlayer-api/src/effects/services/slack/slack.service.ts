import { Clock, Context, Effect, Layer, Redacted } from 'effect'
import * as Config from 'effect/Config'

import { safeSignatureEqual } from '../../../lib/safe-signature-equal'
import { logger } from '../../../logger'
import { layerWhenConfigured } from '../../layer-when-configured'
import { SlackProviderClient, SlackProviderClientLive } from './slack.client'
import { dispatchArtifactEvent, dispatchCommentEvent } from './slack.dispatch'
import {
	SlackIntegrationUnavailableError,
	SlackNeedsReauthError,
	SlackOAuthError,
	SlackWebhookRequestTooOldError,
	SlackWebhookSignatureInvalidError,
} from './slack.errors'
import {
	computeSlackSignature,
	interactionLogFields,
	parseInteractionPayload,
	SLACK_REQUEST_MAX_AGE_SECONDS,
} from './slack.interactions'
import { buildInstallUrl, slackConnectionFromOAuthResponse, slackOAuthRedirectUrlFromApiOrigin } from './slack.oauth'
import {
	consumeSlackInstallState,
	createSlackInstallState,
	disconnectSlackIntegration,
	getSlackConnectionStatus,
	markSlackConnectionNeedsReauth,
	recordSlackConnection,
	requireSlackConnection,
	setSlackIntegrationEnabled,
} from './slack.persistence'
import type { SlackServiceShape } from './slack.types'

export class SlackService extends Context.Service<SlackService, SlackServiceShape>()('SlackService') {}

const SlackServiceImplementationLive = Layer.effect(
	SlackService,
	Effect.gen(function* () {
		const clientId = yield* Config.String('SLACK_CLIENT_ID')
		const appId = yield* Config.String('SLACK_APP_ID')
		const signingSecret = yield* Config.Redacted('SLACK_SIGNING_SECRET')
		const apiBaseUrl = yield* Config.String('SLACK_API_BASE_URL').pipe(Config.withDefault('https://slack.com'))
		const apiOrigin = yield* Config.URL('OPENLAYER_API_ORIGIN').pipe(
			Config.withDefault(new URL('http://localhost:8700')),
		)
		const oauthRedirectUrl = yield* Config.URL('SLACK_OAUTH_REDIRECT_URL').pipe(
			Config.withDefault(slackOAuthRedirectUrlFromApiOrigin(apiOrigin)),
			Config.map((url) => url.toString()),
		)
		const appOrigin = yield* Config.String('APP_ORIGIN')
		const scopes = yield* Config.String('SLACK_BOT_SCOPES').pipe(
			Config.withDefault('chat:write,chat:write.public,channels:read,groups:read'),
		)
		const slack = yield* SlackProviderClient
		return {
			configured: true,
			createInstallUrl: Effect.fn('slack.create_install_url')(function* ({ requestedByUserId }) {
				const { state, expiresAt } = yield* createSlackInstallState({ requestedByUserId })
				return {
					url: buildInstallUrl({
						slackApiBaseUrl: apiBaseUrl,
						clientId,
						scopes,
						oauthRedirectUrl,
						state,
					}),
					expiresAt,
				}
			}),
			exchangeCode: Effect.fn('slack.exchange_code')(function* ({ code, state }) {
				const claim = yield* consumeSlackInstallState(state)
				const response = yield* slack
					.exchangeOAuthCode({ code })
					.pipe(
						Effect.mapError(
							(error): SlackOAuthError =>
								new SlackOAuthError({ code: 'slack_oauth_failed', cause: error }),
						),
					)
				const install = yield* slackConnectionFromOAuthResponse({
					response,
					connectedByUserId: claim.requestedByUserId,
					scopes,
					appId: appId || null,
				})
				yield* recordSlackConnection(install.connection)
				yield* setSlackIntegrationEnabled(true)
				const result = install.teamName ? { teamName: install.teamName } : {}
				yield* Effect.annotateCurrentSpan({ has_team_name: Boolean(result.teamName) })
				return result
			}),
			getStatus: Effect.fn('slack.get_status')(function* () {
				const status = yield* getSlackConnectionStatus()
				yield* Effect.annotateCurrentSpan({
					connected: status.connected,
					enabled: status.enabled,
					needs_reauth: status.needsReauth,
				})
				return status
			}),
			disconnect: Effect.fn('slack.disconnect')(function* () {
				return yield* disconnectSlackIntegration()
			}),
			listChannels: Effect.fn('slack.list_channels')(function* () {
				const connection = yield* requireSlackConnection()
				const channels = yield* slack.paginateChannels(Redacted.make(connection.bot_access_token)).pipe(
					Effect.catchTag(['SlackTokenRevokedError', 'SlackMissingScopeError'], (error) =>
						markSlackConnectionNeedsReauth(error._tag).pipe(
							Effect.catchTag('SlackIntegrationUnavailableError', () => Effect.void),
							Effect.flatMap(() => Effect.fail(new SlackNeedsReauthError({ lastErrorCode: error._tag }))),
						),
					),
					Effect.catchTags({
						SlackNotInChannelError: (cause) => Effect.fail(new SlackIntegrationUnavailableError({ cause })),
						SlackChannelNotFoundError: (cause) =>
							Effect.fail(new SlackIntegrationUnavailableError({ cause })),
						SlackRateLimitError: (cause) => Effect.fail(new SlackIntegrationUnavailableError({ cause })),
						SlackApiUnavailableError: (cause) =>
							Effect.fail(new SlackIntegrationUnavailableError({ cause })),
						SlackUnexpectedResponseError: (cause) =>
							Effect.fail(new SlackIntegrationUnavailableError({ cause })),
						SlackOAuthError: (cause) => Effect.fail(new SlackIntegrationUnavailableError({ cause })),
					}),
				)
				yield* Effect.annotateCurrentSpan({ channel_count: channels.length })
				return channels
			}),
			dispatchArtifactEvent: Effect.fn('slack.dispatch_artifact_event')(function* (event) {
				yield* Effect.annotateCurrentSpan({
					task_id: event.taskId,
					artifact_id: event.artifactId,
				})
				return yield* dispatchArtifactEvent({ event, appOrigin, postMessage: slack.postMessage })
			}),
			dispatchCommentEvent: Effect.fn('slack.dispatch_comment_event')(function* (event) {
				yield* Effect.annotateCurrentSpan({
					task_id: event.taskId,
					comment_id: event.commentId,
				})
				return yield* dispatchCommentEvent({ event, appOrigin, postMessage: slack.postMessage })
			}),
			verifyInteractionRequest: Effect.fn('slack.verify_interaction_request')(function* ({ rawBody, headers }) {
				const providedSignature = headers.get('X-Slack-Signature')
				const timestampHeader = headers.get('X-Slack-Request-Timestamp')
				if (!providedSignature) {
					return yield* Effect.fail(
						new SlackWebhookSignatureInvalidError({ reason: 'missing_signature_header' }),
					)
				}
				if (!timestampHeader) {
					return yield* Effect.fail(
						new SlackWebhookSignatureInvalidError({ reason: 'missing_timestamp_header' }),
					)
				}
				const timestampSeconds = Number(timestampHeader)
				if (!Number.isFinite(timestampSeconds)) {
					return yield* Effect.fail(
						new SlackWebhookSignatureInvalidError({ reason: 'invalid_timestamp_header' }),
					)
				}

				// Reject requests more than 5 minutes old before the signature is trusted.
				const nowMillis = yield* Clock.currentTimeMillis
				const ageSeconds = Math.abs(nowMillis / 1000 - timestampSeconds)
				if (ageSeconds > SLACK_REQUEST_MAX_AGE_SECONDS) {
					return yield* Effect.fail(new SlackWebhookRequestTooOldError({ ageSeconds }))
				}

				const expectedSignature = computeSlackSignature({
					signingSecret: Redacted.value(signingSecret),
					timestamp: timestampHeader,
					rawBody,
				})
				if (!safeSignatureEqual(expectedSignature, providedSignature)) {
					return yield* Effect.fail(new SlackWebhookSignatureInvalidError({ reason: 'signature_mismatch' }))
				}

				const payload = yield* parseInteractionPayload(rawBody)
				yield* Effect.annotateCurrentSpan({ interaction_type: payload.type })
				return payload
			}),
			handleInteractionPayload: Effect.fn('slack.handle_interaction_payload')(function* (payload) {
				return yield* Effect.logInfo('Slack interaction received').pipe(
					Effect.annotateLogs(interactionLogFields(payload)),
					Effect.catchCause((cause) =>
						Effect.sync(() => logger.error(cause, { error_type: 'slack_interaction_processing' })),
					),
				)
			}),
		}
	}),
)

export const SlackServiceLiveBase = SlackServiceImplementationLive.pipe(Layer.provideMerge(SlackProviderClientLive))

const slackNotConfigured = () =>
	Effect.fail(new SlackIntegrationUnavailableError({ cause: 'Slack is not configured on this server' }))

export const SlackServiceDisabled = Layer.succeed(SlackService, {
	configured: false,
	createInstallUrl: slackNotConfigured,
	exchangeCode: slackNotConfigured,
	getStatus: () => Effect.succeed({ connected: false, enabled: false, needsReauth: false }),
	disconnect: slackNotConfigured,
	listChannels: slackNotConfigured,
	dispatchArtifactEvent: () => Effect.void,
	dispatchCommentEvent: () => Effect.void,
	verifyInteractionRequest: () =>
		Effect.fail(new SlackWebhookSignatureInvalidError({ reason: 'Slack is not configured on this server' })),
	handleInteractionPayload: () => Effect.void,
})

export const SlackServiceLive = layerWhenConfigured('SLACK_CLIENT_ID', SlackServiceLiveBase, SlackServiceDisabled)
