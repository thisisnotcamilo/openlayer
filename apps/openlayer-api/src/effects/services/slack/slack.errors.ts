import { Data } from 'effect'

export class SlackOAuthError extends Data.TaggedError('SlackOAuthError')<{
	code?: string
	cause?: unknown
}> {}

export class SlackTokenRevokedError extends Data.TaggedError('SlackTokenRevokedError')<{
	code?: string
	cause?: unknown
}> {}

export class SlackMissingScopeError extends Data.TaggedError('SlackMissingScopeError')<{
	needed?: string
	provided?: string
	cause?: unknown
}> {}

export class SlackNotInChannelError extends Data.TaggedError('SlackNotInChannelError')<{
	channelId: string
	code?: string
	cause?: unknown
}> {}

export class SlackChannelNotFoundError extends Data.TaggedError('SlackChannelNotFoundError')<{
	channelId: string
	code?: string
	cause?: unknown
}> {}

export class SlackRateLimitError extends Data.TaggedError('SlackRateLimitError')<{
	retryAfterMs?: number
	cause?: unknown
}> {}

export class SlackApiUnavailableError extends Data.TaggedError('SlackApiUnavailableError')<{
	cause?: unknown
}> {}

export class SlackUnexpectedResponseError extends Data.TaggedError('SlackUnexpectedResponseError')<{
	code?: string
	cause?: unknown
}> {}

export class SlackNotConnectedError extends Data.TaggedError('SlackNotConnectedError')<{}> {}

export class SlackInstallStateInvalidError extends Data.TaggedError('SlackInstallStateInvalidError')<{
	reason?: string
}> {}

export class SlackNeedsReauthError extends Data.TaggedError('SlackNeedsReauthError')<{
	lastErrorCode?: string
}> {}

export class SlackIntegrationUnavailableError extends Data.TaggedError('SlackIntegrationUnavailableError')<{
	cause?: unknown
}> {}

// Attacker-triggerable, so it is warn-logged, never error-logged.
export class SlackWebhookSignatureInvalidError extends Data.TaggedError('SlackWebhookSignatureInvalidError')<{
	reason?: string
}> {}

export class SlackWebhookRequestTooOldError extends Data.TaggedError('SlackWebhookRequestTooOldError')<{
	ageSeconds?: number
}> {}

export class SlackWebhookMalformedRequestError extends Data.TaggedError('SlackWebhookMalformedRequestError')<{
	reason?: string
}> {}
