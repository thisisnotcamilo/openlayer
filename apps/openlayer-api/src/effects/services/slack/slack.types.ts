import type { slackNotificationAutomations } from '@openlayer/db/tables/slack-notification-automations'
import type { tasks } from '@openlayer/db/tables/tasks'
import type { Identity } from '@openlayer/identity'
import type { Effect, Redacted } from 'effect'
import type { HttpClient } from 'effect/http/HttpClient'
import * as Schema from 'effect/Schema'

import type { PostgresDb } from '../postgres/postgres-db.service'
import type {
	SlackApiUnavailableError,
	SlackChannelNotFoundError,
	SlackInstallStateInvalidError,
	SlackIntegrationUnavailableError,
	SlackMissingScopeError,
	SlackNeedsReauthError,
	SlackNotConnectedError,
	SlackNotInChannelError,
	SlackOAuthError,
	SlackRateLimitError,
	SlackTokenRevokedError,
	SlackUnexpectedResponseError,
	SlackWebhookMalformedRequestError,
	SlackWebhookRequestTooOldError,
	SlackWebhookSignatureInvalidError,
} from './slack.errors'
import type { SlackOAuthAccessResponse } from './slack.schema'

export type SlackChannel = { id: string; name: string; isPrivate: boolean }

export type SlackClientConfig = {
	clientId: string
	clientSecret: Redacted.Redacted<string>
	oauthRedirectUrl: string
}

type SlackPostMessageInput = {
	botToken: Redacted.Redacted<string>
	channelId: string
	blocks: SlackBlock[]
	threadTs?: string
	broadcast?: boolean
}

type SlackPostMessageResult = { ts: string }

export type SlackPostMessage = (
	input: SlackPostMessageInput,
) => Effect.Effect<SlackPostMessageResult, SlackProviderError, HttpClient>

type SlackExchangeOAuthCodeInput = { code: string }

export type SlackSdkClient = {
	postMessage: SlackPostMessage
	exchangeOAuthCode: (
		input: SlackExchangeOAuthCodeInput,
	) => Effect.Effect<SlackOAuthAccessResponse, SlackProviderError, HttpClient>
	paginateChannels: (
		botToken: Redacted.Redacted<string>,
	) => Effect.Effect<readonly SlackChannel[], SlackProviderError, HttpClient>
}

export type SlackClassifyContext = { channelId?: string; oauth?: boolean }

type SlackAutomationEventType = 'design-discussion' | 'design-prd' | 'design-tdd' | 'structure-outline' | 'comment'

export type SlackArtifactAutomationEventType = Exclude<SlackAutomationEventType, 'comment'>

export type SlackApiResponseBody = {
	ok?: unknown
	error?: string
	needed?: string
	provided?: string
}

export type SlackConnectionStatus = {
	connected: boolean
	enabled: boolean
	needsReauth: boolean
	teamName?: string
	lastErrorCode?: string
}

export type SlackArtifactEvent = {
	taskId: string
	taskSlug: string | null
	artifactId: string
	fileName: string
	artifactType: string | undefined
	resourceOwnerUserId: string
	actorUserId: string
	created: boolean
	versionNumber?: number
}

export type SlackBlock = Record<string, unknown>

type SlackCommentEvent = {
	taskId: string
	taskSlug?: string | null
	artifactId: string
	fileName: string
	commentId: string
	resourceOwnerUserId: string
	commenterUserId: string
	contentText: string
	quotedText?: string
}

export type SlackEvent = SlackArtifactEvent | SlackCommentEvent

export type AutomationMessage = {
	rootBlocks: SlackBlock[]
	replyBlocks: SlackBlock[]
	broadcast: boolean
}

export type MatchingAutomationRow = {
	automation: typeof slackNotificationAutomations.$inferSelect
	task: typeof tasks.$inferSelect | null
}

export type AutomationMessageBuilder = (
	row: MatchingAutomationRow,
	actorDisplayName: string | null,
) => AutomationMessage | null

export type DeliveryContext = {
	taskId: string
	automationId: string
	channelId: string
}

export type DispatchArtifactEventInput = {
	event: SlackArtifactEvent
	appOrigin: string
	postMessage: SlackPostMessage
}

export type DispatchCommentEventInput = {
	event: SlackCommentEvent
	appOrigin: string
	postMessage: SlackPostMessage
}

export type DeliverToAutomationInput = {
	event: SlackEvent
	row: MatchingAutomationRow
	botToken: Redacted.Redacted<string>
	actorDisplayName: string | null
	postMessage: SlackPostMessage
	buildMessage: AutomationMessageBuilder
}

export type EnsureSlackThreadRootInput = {
	postMessage: SlackPostMessage
	botToken: Redacted.Redacted<string>
	automationId: string
	channelId: string
	taskId: string
	rootBlocks: SlackBlock[]
}

export type EnsureSlackThreadRootResult = { rootTs: string; created: boolean }

export type SlackThreadClaimReleaseContext = DeliveryContext & { threadId: string }

export type CreateSlackInstallStateInput = {
	requestedByUserId: string
}

export type CreateSlackInstallStateResult = { state: string; expiresAt: number }

export type ConsumeSlackInstallStateResult = { requestedByUserId: string }

export type MarkSlackThreadDeliveryFailedInput = {
	automationId: string
	channelId: string
	taskId: string
	errorCode: string
}

export type BuildSlackInstallUrlInput = {
	slackApiBaseUrl: string
	clientId: string
	scopes: string
	oauthRedirectUrl: string
	state: string
}

export type SlackConnectionFromOAuthResponseInput = {
	response: SlackOAuthAccessResponse
	connectedByUserId: string
	scopes: string
	appId: string | null
}

export type SlackConnectionFromOAuthResponseResult = {
	connection: RecordSlackConnectionInput
	teamName: string | null
}

type SlackServiceCreateInstallUrlInput = CreateSlackInstallStateInput

type SlackServiceCreateInstallUrlResult = { url: string; expiresAt: number }

type SlackServiceExchangeCodeInput = { code: string; state: string }

type SlackServiceExchangeCodeResult = { teamName?: string }

// `action_id` and `value` are optional because buttons, selects, and overflows differ.
const SlackInteractionAction = Schema.Struct({
	action_id: Schema.optional(Schema.String),
	value: Schema.optional(Schema.String),
})
type SlackInteractionAction = Schema.Schema.Type<typeof SlackInteractionAction>

// `type` is the only field Slack guarantees on every interaction shape.
// https://docs.slack.dev/interactivity/handling-user-interaction
export const SlackInteractionPayload = Schema.Struct({
	type: Schema.String,
	team: Schema.optional(Schema.Struct({ id: Schema.String })),
	user: Schema.optional(Schema.Struct({ id: Schema.String })),
	channel: Schema.optional(Schema.Struct({ id: Schema.String })),
	message: Schema.optional(Schema.Struct({ ts: Schema.String })),
	actions: Schema.optional(Schema.Array(SlackInteractionAction)),
	response_url: Schema.optional(Schema.String),
})
export type SlackInteractionPayload = Schema.Schema.Type<typeof SlackInteractionPayload>

type SlackInteractionRequestInput = {
	rawBody: string
	headers: Headers
}

export type SlackServiceShape = {
	readonly configured: boolean
	createInstallUrl: (
		input: SlackServiceCreateInstallUrlInput,
	) => Effect.Effect<SlackServiceCreateInstallUrlResult, SlackIntegrationUnavailableError, PostgresDb>
	exchangeCode: (
		input: SlackServiceExchangeCodeInput,
	) => Effect.Effect<
		SlackServiceExchangeCodeResult,
		SlackInstallStateInvalidError | SlackOAuthError | SlackIntegrationUnavailableError,
		PostgresDb | HttpClient
	>
	getStatus: () => Effect.Effect<SlackConnectionStatus, SlackIntegrationUnavailableError, PostgresDb>
	disconnect: () => Effect.Effect<void, SlackIntegrationUnavailableError, PostgresDb>
	listChannels: () => Effect.Effect<
		readonly SlackChannel[],
		SlackNotConnectedError | SlackNeedsReauthError | SlackIntegrationUnavailableError,
		PostgresDb | HttpClient
	>
	dispatchArtifactEvent: (event: SlackArtifactEvent) => Effect.Effect<void, never, PostgresDb | Identity | HttpClient>
	dispatchCommentEvent: (event: SlackCommentEvent) => Effect.Effect<void, never, PostgresDb | Identity | HttpClient>
	verifyInteractionRequest: (
		input: SlackInteractionRequestInput,
	) => Effect.Effect<
		SlackInteractionPayload,
		SlackWebhookSignatureInvalidError | SlackWebhookRequestTooOldError | SlackWebhookMalformedRequestError
	>
	handleInteractionPayload: (payload: SlackInteractionPayload) => Effect.Effect<void, never>
}

export type RecordSlackConnectionInput = {
	connectedByUserId: string
	botAccessToken: string
	botUserId: string
	scopes: string
	teamId: string | null
	teamName: string | null
	appId: string | null
}

export type SlackProviderError =
	| SlackOAuthError
	| SlackTokenRevokedError
	| SlackMissingScopeError
	| SlackNotInChannelError
	| SlackChannelNotFoundError
	| SlackRateLimitError
	| SlackApiUnavailableError
	| SlackUnexpectedResponseError

export type FormatArtifactSlackMessageInput = {
	event: SlackArtifactEvent
	appOrigin: string
	taskName?: string | null
	ownerName?: string | null
}

export type FormatCommentSlackMessageInput = {
	event: SlackCommentEvent
	appOrigin: string
	taskName?: string | null
	commenterName?: string | null
}
