import { createHmac } from 'node:crypto'

import { Effect } from 'effect'
import * as Schema from 'effect/Schema'

import { SlackWebhookMalformedRequestError } from './slack.errors'
import { SlackInteractionPayload } from './slack.types'

const SLACK_SIGNATURE_VERSION = 'v0'

// Slack's recommended replay window.
export const SLACK_REQUEST_MAX_AGE_SECONDS = 300

export function computeSlackSignature(input: { signingSecret: string; timestamp: string; rawBody: string }): string {
	const baseString = `${SLACK_SIGNATURE_VERSION}:${input.timestamp}:${input.rawBody}`
	const digest = createHmac('sha256', input.signingSecret).update(baseString).digest('hex')
	return `${SLACK_SIGNATURE_VERSION}=${digest}`
}

const decodeSlackInteractionPayload = Schema.decodeUnknownEffect(SlackInteractionPayload)

export function parseInteractionPayload(
	rawBody: string,
): Effect.Effect<SlackInteractionPayload, SlackWebhookMalformedRequestError> {
	const payloadField = new URLSearchParams(rawBody).get('payload')
	if (payloadField === null) {
		return Effect.fail(new SlackWebhookMalformedRequestError({ reason: 'missing_payload_field' }))
	}
	return Effect.try({
		try: () => JSON.parse(payloadField) as unknown,
		catch: (cause) =>
			new SlackWebhookMalformedRequestError({
				reason: cause instanceof Error ? `invalid_payload_json: ${cause.message}` : 'invalid_payload_json',
			}),
	}).pipe(
		Effect.flatMap((parsed) =>
			decodeSlackInteractionPayload(parsed).pipe(
				Effect.mapError(
					(cause) =>
						new SlackWebhookMalformedRequestError({
							reason: `payload_schema_mismatch: ${cause.message}`,
						}),
				),
			),
		),
	)
}

function actionIds(payload: SlackInteractionPayload): string[] {
	if (!payload.actions) return []
	return payload.actions
		.map((action) => action.action_id)
		.filter((actionId): actionId is string => typeof actionId === 'string')
}

function actionValues(payload: SlackInteractionPayload): string[] {
	if (!payload.actions) return []
	return payload.actions.map((action) => action.value).filter((value): value is string => typeof value === 'string')
}

export function interactionLogFields(payload: SlackInteractionPayload) {
	return {
		type: payload.type,
		team_id: payload.team?.id,
		user_id: payload.user?.id,
		channel_id: payload.channel?.id,
		message_ts: payload.message?.ts,
		action_ids: actionIds(payload),
		action_values: actionValues(payload),
		has_response_url: Boolean(payload.response_url),
	}
}
