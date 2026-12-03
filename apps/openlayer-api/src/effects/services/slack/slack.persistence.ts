import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { slackIntegrationInstallStates } from '@openlayer/db/tables/slack-integration-install-states'
import { slackIntegrations, type SlackIntegration } from '@openlayer/db/tables/slack-integrations'
import { slackNotificationThreads } from '@openlayer/db/tables/slack-notification-threads'
import { and, eq, sql } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import {
	generateInstallState,
	hashInstallState,
	INSTALL_STATE_TTL_MS,
	isClaimableInstallState,
} from '../../../lib/integration-install-states'
import { PostgresDb } from '../postgres/postgres-db.service'
import {
	SlackInstallStateInvalidError,
	SlackIntegrationUnavailableError,
	SlackNeedsReauthError,
	SlackNotConnectedError,
} from './slack.errors'
import type {
	ConsumeSlackInstallStateResult,
	CreateSlackInstallStateInput,
	CreateSlackInstallStateResult,
	MarkSlackThreadDeliveryFailedInput,
	RecordSlackConnectionInput,
	SlackConnectionStatus,
} from './slack.types'

// The `state` binds the install to the openlayer admin who requested it, so a Slack admin who is not an
// openlayer admin can complete it.
export const createSlackInstallState = (
	input: CreateSlackInstallStateInput,
): Effect.Effect<CreateSlackInstallStateResult, SlackIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		const state = generateInstallState()
		const expiresAt = (yield* Clock.currentTimeMillis) + INSTALL_STATE_TTL_MS

		yield* pg
			.query(
				pg.client.insert(slackIntegrationInstallStates).values({
					state_token_hash: hashInstallState(state),
					requested_by_user_id: input.requestedByUserId,
					expires_at: BigInt(expiresAt),
				}),
			)
			.pipe(
				Effect.tapError((error) => Effect.logError('Slack install-state insert failed', error)),
				Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })),
			)

		return { state, expiresAt }
	})

export const getSlackConnectionStatus = (): Effect.Effect<
	SlackConnectionStatus,
	SlackIntegrationUnavailableError,
	PostgresDb
> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		const [row] = yield* pg
			.query(
				pg.client
					.select({ integration: slackIntegrations, settings: organizationSettings })
					.from(organizationSettings)
					.leftJoin(slackIntegrations, sql`true`)
					.limit(1),
			)
			.pipe(Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })))

		const integration = row?.integration
		return {
			connected: Boolean(integration),
			enabled: Boolean(row?.settings.slack_integration_enabled && integration && !integration.needs_reauth),
			needsReauth: integration?.needs_reauth ?? false,
			teamName: integration?.slack_team_name ?? undefined,
			lastErrorCode: integration?.last_error_code ?? undefined,
		}
	})

export const disconnectSlackIntegration = (): Effect.Effect<void, SlackIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		yield* pg
			.query(pg.client.delete(slackIntegrations))
			.pipe(Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })))
		yield* setSlackIntegrationEnabled(false)
	})

export const consumeSlackInstallState = (
	state: string,
): Effect.Effect<
	ConsumeSlackInstallStateResult,
	SlackInstallStateInvalidError | SlackIntegrationUnavailableError,
	PostgresDb
> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		const now = BigInt(yield* Clock.currentTimeMillis)
		return yield* pg
			.transaction((tx) =>
				Effect.gen(function* () {
					const [claim] = yield* tx.query(
						tx.client
							.update(slackIntegrationInstallStates)
							.set({ consumed_at: now })
							.where(isClaimableInstallState(slackIntegrationInstallStates, state, now))
							.returning(),
					)
					if (!claim) {
						return yield* Effect.fail(new SlackInstallStateInvalidError({ reason: 'invalid_or_expired' }))
					}
					return { requestedByUserId: claim.requested_by_user_id }
				}),
			)
			.pipe(
				Effect.catchTag('SlackInstallStateInvalidError', (error) => Effect.fail(error)),
				Effect.catchTag('PostgresDbQueryError', (cause) =>
					Effect.fail(new SlackIntegrationUnavailableError({ cause })),
				),
				Effect.catchTag('PostgresDbTransactionError', (cause) =>
					Effect.fail(new SlackIntegrationUnavailableError({ cause })),
				),
			)
	})

export const setSlackIntegrationEnabled = (
	enabled: boolean,
): Effect.Effect<void, SlackIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		return yield* pg
			.query(
				pg.client
					.update(organizationSettings)
					.set({ slack_integration_enabled: enabled, updated_at: BigInt(yield* Clock.currentTimeMillis) }),
			)
			.pipe(
				Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })),
				Effect.asVoid,
			)
	})

export const recordSlackConnection = (
	input: RecordSlackConnectionInput,
): Effect.Effect<void, SlackIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		const now = BigInt(yield* Clock.currentTimeMillis)
		const connection = {
			connected_by_user_id: input.connectedByUserId,
			bot_access_token: input.botAccessToken,
			bot_user_id: input.botUserId,
			scopes: input.scopes,
			slack_team_id: input.teamId,
			slack_team_name: input.teamName,
			app_id: input.appId,
			needs_reauth: false,
			last_error_code: null,
			updated_at: now,
		}
		return yield* pg
			.query(
				pg.client
					.insert(slackIntegrations)
					.values(connection)
					.onConflictDoUpdate({ target: slackIntegrations.singleton, set: connection }),
			)
			.pipe(
				Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })),
				Effect.asVoid,
			)
	})

export const requireSlackConnection = (): Effect.Effect<
	SlackIntegration,
	SlackIntegrationUnavailableError | SlackNotConnectedError | SlackNeedsReauthError,
	PostgresDb
> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		return yield* pg
			.query(
				pg.client
					.select()
					.from(slackIntegrations)

					.limit(1),
			)
			.pipe(
				Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })),
				Effect.flatMap(
					([integration]): Effect.Effect<
						SlackIntegration,
						SlackNotConnectedError | SlackNeedsReauthError
					> => {
						if (!integration) return Effect.fail(new SlackNotConnectedError())
						if (integration.needs_reauth) {
							return Effect.fail(
								new SlackNeedsReauthError({
									lastErrorCode: integration.last_error_code ?? undefined,
								}),
							)
						}
						return Effect.succeed(integration)
					},
				),
			)
	})

export const markSlackConnectionNeedsReauth = (
	lastErrorCode: string,
): Effect.Effect<void, SlackIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		return yield* pg
			.query(
				pg.client.update(slackIntegrations).set({
					needs_reauth: true,
					last_error_code: lastErrorCode,
					updated_at: BigInt(yield* Clock.currentTimeMillis),
				}),
			)
			.pipe(
				Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })),
				Effect.asVoid,
			)
	})

export const markSlackThreadDeliveryFailed = (
	input: MarkSlackThreadDeliveryFailedInput,
): Effect.Effect<void, SlackIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		return yield* pg
			.query(
				pg.client
					.update(slackNotificationThreads)
					.set({
						status: 'failed',
						last_error_code: input.errorCode,
						updated_at: BigInt(yield* Clock.currentTimeMillis),
					})
					.where(
						and(
							eq(slackNotificationThreads.automation_id, input.automationId),
							eq(slackNotificationThreads.channel_id, input.channelId),
							eq(slackNotificationThreads.task_id, input.taskId),
						),
					),
			)
			.pipe(
				Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })),
				Effect.asVoid,
			)
	})
