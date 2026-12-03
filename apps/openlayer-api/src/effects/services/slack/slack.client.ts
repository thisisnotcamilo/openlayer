import { Config, Context, Effect, Layer, Redacted } from 'effect'

import { chatPostMessage } from './operations/chat-post-message'
import { conversationsList } from './operations/conversations-list'
import { oauthV2Access } from './operations/oauth-v2-access'
import { makeSlackHttpClient } from './slack-http-client'
import type { SlackChannel, SlackClientConfig, SlackSdkClient } from './slack.types'

export class SlackProviderClient extends Context.Service<SlackProviderClient, SlackSdkClient>()(
	'SlackProviderClient',
) {}

const observeSlackProviderFailure = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
	effect.pipe(Effect.tapError((error) => Effect.logError('Slack provider operation failed', error)))

export const SlackProviderClientLive = Layer.effect(
	SlackProviderClient,
	Effect.gen(function* () {
		const slackHttp = makeSlackHttpClient(
			yield* Config.String('SLACK_API_BASE_URL').pipe(Config.withDefault('https://slack.com')),
		)
		const config: SlackClientConfig = {
			clientId: yield* Config.String('SLACK_CLIENT_ID'),
			clientSecret: yield* Config.Redacted('SLACK_CLIENT_SECRET'),
			oauthRedirectUrl: yield* Config.String('SLACK_OAUTH_REDIRECT_URL').pipe(
				Config.withDefault(
					new URL(
						'/integrations/slack/callback',
						yield* Config.URL('OPENLAYER_API_ORIGIN').pipe(
							Config.withDefault(new URL('http://localhost:8700')),
						),
					).toString(),
				),
			),
		}
		const paginateChannels = (
			botToken: Redacted.Redacted<string>,
			cursor?: string,
			seenCursors = new Set<string>(),
		): ReturnType<SlackSdkClient['paginateChannels']> =>
			observeSlackProviderFailure(conversationsList(slackHttp, { botToken, cursor })).pipe(
				Effect.flatMap((response) => {
					const channels: readonly SlackChannel[] = response.channels.map((channel) => ({
						id: channel.id,
						name: channel.name,
						isPrivate: channel.is_private,
					}))
					const nextCursor = response.response_metadata?.next_cursor?.trim()
					if (!nextCursor || seenCursors.has(nextCursor)) return Effect.succeed(channels)
					const nextSeenCursors = new Set(seenCursors)
					nextSeenCursors.add(nextCursor)
					return paginateChannels(botToken, nextCursor, nextSeenCursors).pipe(
						Effect.map((next) => [...channels, ...next]),
					)
				}),
			)

		return SlackProviderClient.of({
			exchangeOAuthCode: ({ code }) =>
				observeSlackProviderFailure(
					oauthV2Access(slackHttp, {
						clientId: config.clientId,
						clientSecret: config.clientSecret,
						code: Redacted.make(code),
						redirectUri: config.oauthRedirectUrl,
					}),
				),
			postMessage: (input) =>
				observeSlackProviderFailure(chatPostMessage(slackHttp, input)).pipe(Effect.map(({ ts }) => ({ ts }))),
			paginateChannels,
		})
	}),
)
