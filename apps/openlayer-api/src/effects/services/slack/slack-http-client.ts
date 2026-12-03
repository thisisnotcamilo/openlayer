import { Effect } from 'effect'
import * as HttpClient from 'effect/http/HttpClient'
import * as HttpClientRequest from 'effect/http/HttpClientRequest'
import type * as HttpClientResponse from 'effect/http/HttpClientResponse'

import { SlackApiUnavailableError } from './slack.errors'

export type SlackHttpClient = {
	readonly execute: (
		request: HttpClientRequest.HttpClientRequest,
	) => Effect.Effect<HttpClientResponse.HttpClientResponse, SlackApiUnavailableError, HttpClient.HttpClient>
}

export const makeSlackHttpClient = (apiBaseUrl: string): SlackHttpClient => ({
	execute: (request) => {
		const path = request.url.split(/[?#]/, 1)[0] ?? ''
		const attributes = { method: request.method, path }
		return Effect.gen(function* () {
			const httpClient = yield* HttpClient.HttpClient
			return yield* httpClient.execute(request.pipe(HttpClientRequest.prependUrl(apiBaseUrl)))
		}).pipe(
			Effect.tap((response) =>
				Effect.logInfo('Slack HTTP response').pipe(
					Effect.annotateLogs({ ...attributes, status: response.status }),
				),
			),
			// HttpClientError retains the complete request, including authorization headers and
			// form bodies. Do not allow credentials to cross into logs as an error cause.
			Effect.catchTag('HttpClientError', () =>
				Effect.fail(
					new SlackApiUnavailableError({
						cause: { type: 'SlackHttpTransportError', method: request.method, path },
					}),
				),
			),
			Effect.withSpan('slack.http_request', { attributes }),
		)
	},
})
