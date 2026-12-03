import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { slackIntegrationInstallStates } from '@openlayer/db/tables/slack-integration-install-states'
import { slackIntegrations } from '@openlayer/db/tables/slack-integrations'
import type { Identity } from '@openlayer/identity'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { ConfigProvider, Effect, Layer, ManagedRuntime, Predicate } from 'effect'
import * as HttpClient from 'effect/http/HttpClient'
import type { HttpClientRequest } from 'effect/http/HttpClientRequest'
import * as HttpClientResponse from 'effect/http/HttpClientResponse'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type PostgresDb, PostgresDbLive } from '../../src/effects/services/postgres/postgres-db.service'
import { SlackInstallStateInvalidError } from '../../src/effects/services/slack/slack.errors'
import { recordSlackConnection } from '../../src/effects/services/slack/slack.persistence'
import { SlackService, SlackServiceLiveBase } from '../../src/effects/services/slack/slack.service'
import { testIdentityLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('Slack connect service', () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let runtime: ManagedRuntime.ManagedRuntime<SlackService | PostgresDb | Identity | HttpClient.HttpClient, unknown>
	let oauthRequests: Array<Record<string, unknown>> = []

	beforeAll(async () => {
		const testDb = await createTestDb('slack_connect_service')
		cleanupTestDb = testDb.cleanup
		db = testDb.db

		const configLayer = ConfigProvider.layer(
			ConfigProvider.fromUnknown({
				SLACK_CLIENT_ID: 'client-id',
				SLACK_CLIENT_SECRET: 'client-secret',
				SLACK_APP_ID: 'app-id',
				SLACK_SIGNING_SECRET: 'signing-secret',
				SLACK_API_BASE_URL: 'https://slack.test',
				SLACK_OAUTH_REDIRECT_URL: 'https://api.example.test/integrations/slack/callback',
				APP_ORIGIN: 'https://app.example.test',
			}),
		)
		const httpClientLayer = Layer.succeed(
			HttpClient.HttpClient,
			HttpClient.make((request, url) =>
				Effect.sync(() => {
					if (!url.pathname.endsWith('/api/oauth.v2.access')) {
						return jsonResponse(request, { ok: false, error: 'unknown_method' }, 404)
					}

					oauthRequests.push(readRequestBody(request))
					return jsonResponse(request, {
						ok: true,
						app_id: 'A123',
						scope: 'chat:write,channels:read',
						access_token: 'xoxb-connected',
						bot_user_id: 'U_BOT',
						team: { id: 'T123', name: 'openlayer' },
					})
				}),
			),
		)
		const identityLayer = testIdentityLayer(db)

		runtime = ManagedRuntime.make(
			Layer.mergeAll(SlackServiceLiveBase, PostgresDbLive(db), identityLayer).pipe(
				Layer.provideMerge(httpClientLayer),
				Layer.provide(configLayer),
			),
		)
	}, 60000)

	afterAll(async () => {
		await runtime?.dispose()
		await cleanupTestDb?.()
	}, 30000)

	it('creates an install state and exchanges it into a connected Slack integration', async () => {
		oauthRequests = []
		const install = await runtime.runPromise(
			Effect.gen(function* () {
				const slack = yield* SlackService
				return yield* slack.createInstallUrl({ requestedByUserId: 'admin-1' })
			}),
		)
		const installUrl = new URL(install.url)
		const state = installUrl.searchParams.get('state')
		expect(state).toBeTruthy()
		expect(installUrl.searchParams.get('client_id')).toBe('client-id')
		expect(installUrl.searchParams.get('redirect_uri')).toBe('https://api.example.test/integrations/slack/callback')

		const [stateRow] = await db.select().from(slackIntegrationInstallStates).limit(1)
		expect(stateRow?.state_token_hash).toBeTruthy()
		expect(stateRow?.state_token_hash).not.toBe(state)

		const result = await runtime.runPromise(
			Effect.gen(function* () {
				const slack = yield* SlackService
				return yield* slack.exchangeCode({ code: 'oauth-code', state: state! })
			}),
		)

		expect(result.teamName).toBe('openlayer')
		expect(oauthRequests[0]).toMatchObject({
			client_id: 'client-id',
			client_secret: 'client-secret',
			code: 'oauth-code',
			redirect_uri: 'https://api.example.test/integrations/slack/callback',
		})

		const [integration] = await db.select().from(slackIntegrations).limit(1)
		expect(integration).toMatchObject({
			bot_user_id: 'U_BOT',
			slack_team_name: 'openlayer',
			needs_reauth: false,
		})

		const [settings] = await db.select().from(organizationSettings).limit(1)
		expect(settings?.slack_integration_enabled).toBe(true)
		const [consumedState] = await db.select().from(slackIntegrationInstallStates).limit(1)
		expect(consumedState?.consumed_at).toBeTruthy()
	})

	it('keeps one integration row when two connects finish at once', async () => {
		// Given two Slack installs completing at the same time
		const connection = (botAccessToken: string) =>
			recordSlackConnection({
				connectedByUserId: 'admin-1',
				botAccessToken,
				botUserId: 'U_BOT',
				scopes: 'chat:write',
				teamId: 'T123',
				teamName: 'openlayer',
				appId: 'A123',
			})

		// When both record their connection
		await runtime.runPromise(
			Effect.all([connection('xoxb-first'), connection('xoxb-second')], { concurrency: 'unbounded' }),
		)

		// Then the server holds one Slack integration, from one of them
		const rows = await db.select().from(slackIntegrations)
		expect(rows).toHaveLength(1)
		expect(['xoxb-first', 'xoxb-second']).toContain(rows[0]?.bot_access_token)
	})

	it('rejects a reused OAuth state before calling Slack', async () => {
		const install = await runtime.runPromise(
			Effect.gen(function* () {
				const slack = yield* SlackService
				return yield* slack.createInstallUrl({ requestedByUserId: 'admin-1' })
			}),
		)
		const state = new URL(install.url).searchParams.get('state')!

		await runtime.runPromise(
			Effect.gen(function* () {
				const slack = yield* SlackService
				return yield* slack.exchangeCode({ code: 'first-code', state })
			}),
		)

		await expect(
			runtime.runPromise(
				Effect.gen(function* () {
					const slack = yield* SlackService
					return yield* slack.exchangeCode({ code: 'second-code', state })
				}),
			),
		).rejects.toBeInstanceOf(SlackInstallStateInvalidError)
	})
})

const jsonResponse = (request: HttpClientRequest, body: unknown, status = 200) =>
	HttpClientResponse.fromWeb(
		request,
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
	)

const readRequestBody = (request: HttpClientRequest): Record<string, unknown> => {
	const body = request.body
	if (!Predicate.isTagged(body, 'Uint8Array')) return {}

	const text = new TextDecoder().decode(body.body)
	if (!text) return {}
	if (body.contentType.includes('application/json')) return JSON.parse(text) as Record<string, unknown>
	return Object.fromEntries(new URLSearchParams(text))
}
