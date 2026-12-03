import { describe, it } from '@effect/vitest'
import { ConfigProvider, Effect, Exit, Layer } from 'effect'
import * as HttpClient from 'effect/http/HttpClient'

import { GitHubService, GitHubServiceLive } from '../../src/effects/services/github/github.service'
import { PostgresDb, PostgresDbLive } from '../../src/effects/services/postgres/postgres-db.service'
import { SlackService, SlackServiceLive } from '../../src/effects/services/slack/slack.service'

// Given an environment with no integration credentials at all
const emptyEnvironment = Layer.mergeAll(
	ConfigProvider.layer(ConfigProvider.fromUnknown({})),
	Layer.succeed(
		HttpClient.HttpClient,
		HttpClient.make(() => Effect.die('a disabled integration must not make an HTTP request')),
	),
)

// The disabled services never query; the database is only here to satisfy the method signatures.
const unusedDatabase = PostgresDbLive({} as never)

describe('optional integrations without credentials', () => {
	it.effect('Slack reports itself not connected and refuses every action', ({ expect }) =>
		Effect.gen(function* () {
			const slack = yield* SlackService

			// Then it says the server has no Slack app
			expect(slack.configured).toBe(false)

			// And the status read answers like a server that never connected Slack
			expect(yield* slack.getStatus()).toEqual({
				connected: false,
				enabled: false,
				needsReauth: false,
			})

			// And every action still reports the integration unavailable
			const actions: ReadonlyArray<Effect.Effect<unknown, unknown, PostgresDb | HttpClient.HttpClient>> = [
				slack.createInstallUrl({ requestedByUserId: 'user' }),
				slack.exchangeCode({ code: 'code', state: 'state' }),
				slack.disconnect(),
				slack.listChannels(),
			]
			for (const action of actions) {
				const exit = yield* Effect.exit(action)
				expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain('SlackIntegrationUnavailableError')
			}
		}).pipe(
			Effect.provide(Layer.mergeAll(SlackServiceLive, unusedDatabase).pipe(Layer.provideMerge(emptyEnvironment))),
		),
	)

	it.effect('GitHub lists no connections and refuses every action', ({ expect }) =>
		Effect.gen(function* () {
			const github = yield* GitHubService

			// Then it says the server has no GitHub App
			expect(github.configured).toBe(false)

			// And the connection list answers like a server that never installed the App
			expect(yield* github.listConnections()).toEqual({ enabled: false, connections: [] })

			// And every action still reports the integration unavailable
			const actions: ReadonlyArray<Effect.Effect<unknown, unknown, PostgresDb | HttpClient.HttpClient>> = [
				github.createInstallUrl({ requestedByUserId: 'user' }),
				github.disconnect({ connectionId: 'connection' }),
				github.refreshConnection({ connectionId: 'connection' }),
			]
			for (const action of actions) {
				const exit = yield* Effect.exit(action)
				expect(Exit.isFailure(exit) && JSON.stringify(exit.cause)).toContain(
					'GitHubIntegrationUnavailableError',
				)
			}
		}).pipe(
			Effect.provide(
				Layer.mergeAll(
					GitHubServiceLive.pipe(Layer.provide(emptyEnvironment)),
					unusedDatabase,
					emptyEnvironment,
				),
			),
		),
	)
})
