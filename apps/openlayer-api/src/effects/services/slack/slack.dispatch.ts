import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { slackNotificationAutomations } from '@openlayer/db/tables/slack-notification-automations'
import { slackNotificationThreads } from '@openlayer/db/tables/slack-notification-threads'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import type { Identity } from '@openlayer/identity'
import { and, eq } from 'drizzle-orm'
import { Clock, Effect, Exit, Redacted } from 'effect'
import type { HttpClient } from 'effect/http/HttpClient'

import { requireInstanceSettingsRow } from '../../../db/organization-settings'
import { resolveUserDisplayNames } from '../../../identity'
import { PostgresDb } from '../postgres/postgres-db.service'
import { artifactTypeToSlackEventType, formatArtifactSlackMessage, formatCommentSlackMessage } from './format'
import { SlackIntegrationUnavailableError } from './slack.errors'
import {
	markSlackConnectionNeedsReauth,
	markSlackThreadDeliveryFailed,
	requireSlackConnection,
} from './slack.persistence'
import type {
	AutomationMessageBuilder,
	DeliveryContext,
	DeliverToAutomationInput,
	DispatchArtifactEventInput,
	DispatchCommentEventInput,
	EnsureSlackThreadRootInput,
	EnsureSlackThreadRootResult,
	MatchingAutomationRow,
	SlackEvent,
	SlackPostMessage,
	SlackProviderError,
	SlackThreadClaimReleaseContext,
} from './slack.types'

export const dispatchArtifactEvent = (
	input: DispatchArtifactEventInput,
): Effect.Effect<void, never, PostgresDb | Identity | HttpClient> =>
	dispatchEventToAutomations(input.event, input.postMessage, (row, ownerName) => {
		const eventType = artifactTypeToSlackEventType(input.event.artifactType)
		if (!eventType || !row.automation.event_types.includes(eventType)) return null
		return formatArtifactSlackMessage(
			{
				event: input.event,
				appOrigin: input.appOrigin,
				taskName: row.task?.name,
				ownerName,
			},
			eventType,
		)
	})

export const dispatchCommentEvent = (
	input: DispatchCommentEventInput,
): Effect.Effect<void, never, PostgresDb | Identity | HttpClient> =>
	dispatchEventToAutomations(input.event, input.postMessage, (row, commenterName) => {
		if (!row.automation.event_types.includes('comment')) return null
		return formatCommentSlackMessage({
			event: input.event,
			appOrigin: input.appOrigin,
			taskName: row.task?.name,
			commenterName,
		})
	})

const dispatchEventToAutomations = (
	event: SlackEvent,
	postMessage: SlackPostMessage,
	buildMessage: AutomationMessageBuilder,
): Effect.Effect<void, never, PostgresDb | Identity | HttpClient> => {
	const context = { taskId: event.taskId }
	return Effect.gen(function* () {
		const slackEnabled = yield* loadSlackIntegrationEnabled()
		yield* Effect.annotateCurrentSpan({ slack_enabled: slackEnabled })
		if (!slackEnabled) return

		const connection = yield* requireSlackConnection()
		const automations = yield* loadEnabledAutomationsForTask(event.taskId)
		yield* Effect.annotateCurrentSpan({ automation_count: automations.length })
		const actorDisplayName = yield* resolveActorDisplayName(actorUserId(event))
		const botToken = Redacted.make(connection.bot_access_token)

		for (const row of automations) {
			yield* deliverToAutomation({ event, row, botToken, actorDisplayName, postMessage, buildMessage })
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.logError('Slack dispatch failed', cause).pipe(Effect.annotateLogs(context)),
		),
	)
}

const deliverToAutomation = (input: DeliverToAutomationInput): Effect.Effect<void, never, PostgresDb | HttpClient> => {
	const { automation, task } = input.row
	const context: DeliveryContext = {
		taskId: input.event.taskId,
		automationId: automation.id,
		channelId: automation.channel_id,
	}
	return Effect.gen(function* () {
		if (!matchesOwnerFilter(automation.owner_user_ids, input.event.resourceOwnerUserId)) return
		if (task?.slack_notifications_muted && isOwnerFiltered(automation.owner_user_ids)) return

		const message = input.buildMessage(input.row, input.actorDisplayName)
		if (!message) return

		const threadRoot = yield* ensureSlackThreadRoot({
			postMessage: input.postMessage,
			botToken: input.botToken,
			automationId: automation.id,
			channelId: automation.channel_id,
			taskId: input.event.taskId,
			rootBlocks: message.rootBlocks,
		})
		if (threadRoot.created) return

		yield* input.postMessage({
			botToken: input.botToken,
			channelId: automation.channel_id,
			blocks: message.replyBlocks,
			threadTs: threadRoot.rootTs,
			broadcast: message.broadcast,
		})
	}).pipe(
		Effect.withSpan('slack.dispatch.deliverToAutomation', {
			attributes: { automation_id: automation.id, channel_id: automation.channel_id },
		}),
		absorbDeliveryFailure(context),
	)
}

const loadSlackIntegrationEnabled = (): Effect.Effect<boolean, SlackIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		return yield* pg
			.query(
				pg.client
					.select({ enabled: organizationSettings.slack_integration_enabled })
					.from(organizationSettings),
			)
			.pipe(
				Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })),
				Effect.map((rows) => requireInstanceSettingsRow(rows).enabled),
			)
	})

const loadEnabledAutomationsForTask = (
	taskId: string,
): Effect.Effect<readonly MatchingAutomationRow[], SlackIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb
		return yield* pg
			.query(
				pg.client
					.select({ automation: slackNotificationAutomations, task: tasks })
					.from(slackNotificationAutomations)
					.innerJoin(tasks, eq(tasks.id, taskId))
					// A channel is the whole team's audience, so only a task shared with the whole team posts there.
					.innerJoin(taskOrganizationAcl, eq(taskOrganizationAcl.task_id, tasks.id))
					.where(eq(slackNotificationAutomations.enabled, true)),
			)
			.pipe(Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })))
	})

const resolveActorDisplayName = (userId: string): Effect.Effect<string | null, never, Identity> =>
	Effect.gen(function* () {
		const displayNamesById = yield* resolveUserDisplayNames([userId])
		return displayNamesById.get(userId) ?? null
	})

const actorUserId = (event: SlackEvent): string =>
	'commenterUserId' in event ? event.commenterUserId : event.resourceOwnerUserId

// A claim winner that fails to publish deletes its `pending` row so the next event re-claims
// instead of deadlocking.
const ensureSlackThreadRoot = (
	input: EnsureSlackThreadRootInput,
): Effect.Effect<
	EnsureSlackThreadRootResult,
	SlackProviderError | SlackIntegrationUnavailableError,
	PostgresDb | HttpClient
> =>
	Effect.gen(function* () {
		const pg = yield* PostgresDb

		return yield* Effect.acquireUseRelease(
			pg
				.query(
					pg.client
						.insert(slackNotificationThreads)
						.values({
							automation_id: input.automationId,
							task_id: input.taskId,
							channel_id: input.channelId,
							status: 'pending',
						})
						.onConflictDoNothing()
						.returning(),
				)
				.pipe(
					Effect.map((rows) => rows[0]),
					Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })),
				),
			(inserted) =>
				inserted
					? Effect.gen(function* () {
							const posted = yield* input.postMessage({
								botToken: input.botToken,
								channelId: input.channelId,
								blocks: input.rootBlocks,
							})
							yield* pg
								.query(
									pg.client
										.update(slackNotificationThreads)
										.set({
											root_thread_ts: posted.ts,
											root_message_ts: posted.ts,
											status: 'ready',
											last_error_code: null,
											updated_at: BigInt(yield* Clock.currentTimeMillis),
										})
										.where(eq(slackNotificationThreads.id, inserted.id)),
								)
								.pipe(Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })))
							return { rootTs: posted.ts, created: true }
						})
					: Effect.gen(function* () {
							const [existing] = yield* pg
								.query(
									pg.client
										.select()
										.from(slackNotificationThreads)
										.where(
											and(
												eq(slackNotificationThreads.automation_id, input.automationId),
												eq(slackNotificationThreads.channel_id, input.channelId),
												eq(slackNotificationThreads.task_id, input.taskId),
											),
										)
										.limit(1),
								)
								.pipe(Effect.mapError((cause) => new SlackIntegrationUnavailableError({ cause })))

							if (existing?.root_thread_ts) return { rootTs: existing.root_thread_ts, created: false }
							return yield* Effect.fail(
								new SlackIntegrationUnavailableError({ cause: 'Slack thread root is pending' }),
							)
						}),
			// Guarded to `pending` so a thread that reached `ready` is never removed.
			(inserted, exit) =>
				inserted && Exit.isFailure(exit)
					? pg
							.query(
								pg.client
									.delete(slackNotificationThreads)
									.where(
										and(
											eq(slackNotificationThreads.id, inserted.id),
											eq(slackNotificationThreads.status, 'pending'),
										),
									),
							)
							.pipe(
								Effect.catchCause((cause) =>
									Effect.gen(function* () {
										const releaseContext: SlackThreadClaimReleaseContext = {
											taskId: input.taskId,
											automationId: input.automationId,
											channelId: input.channelId,
											threadId: inserted.id,
										}
										yield* Effect.logError('Slack thread claim release failed', cause).pipe(
											Effect.annotateLogs(releaseContext),
										)
									}),
								),
							)
					: Effect.void,
		)
	}).pipe(
		Effect.tap((result) => Effect.annotateCurrentSpan({ created: result.created })),
		Effect.withSpan('slack.dispatch.ensureThreadRoot', {
			attributes: {
				automation_id: input.automationId,
				channel_id: input.channelId,
				task_id: input.taskId,
			},
		}),
	)

const matchesOwnerFilter = (ownerUserIds: readonly string[] | null, resourceOwnerUserId: string): boolean =>
	!ownerUserIds || ownerUserIds.length === 0 || ownerUserIds.includes(resourceOwnerUserId)

const isOwnerFiltered = (ownerUserIds: readonly string[] | null): boolean => !!ownerUserIds && ownerUserIds.length > 0

const absorbDeliveryFailure =
	(context: DeliveryContext) =>
	<A, R>(
		delivery: Effect.Effect<A, SlackProviderError | SlackIntegrationUnavailableError, R>,
	): Effect.Effect<void, never, R | PostgresDb> =>
		delivery.pipe(
			Effect.asVoid,
			Effect.tapError((error) =>
				Effect.logError('Slack dispatch failed', error).pipe(
					Effect.annotateLogs({ error_type: 'slack_dispatch_failure', ...context }),
				),
			),
			Effect.catchTags({
				SlackTokenRevokedError: () => markSlackConnectionNeedsReauth('token_revoked'),
				SlackMissingScopeError: () => markSlackConnectionNeedsReauth('missing_scope'),
				SlackNotInChannelError: () =>
					markSlackThreadDeliveryFailed({
						automationId: context.automationId,
						channelId: context.channelId,
						taskId: context.taskId,
						errorCode: 'not_in_channel',
					}),
				SlackChannelNotFoundError: () =>
					markSlackThreadDeliveryFailed({
						automationId: context.automationId,
						channelId: context.channelId,
						taskId: context.taskId,
						errorCode: 'channel_not_found',
					}),
			}),
			Effect.catch(() => Effect.void),
		)
