import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sessions } from '@openlayer/db/tables/sessions'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { getTxId } from '../../../db/get-tx-id'
import { isSessionActive } from '../../../db/session-statuses'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { buildAttributedPrompt } from '../../../lib/session-prompt-attribution'
import { effectOrpcBase } from '../../effect-base'
import { ORPCNotFoundError, ORPCQueuedMessageSendFailedError } from '../../effect-errors'
import { requirePromptQueueAccess } from './queued-messages.access'

export const sendNowQueuedMessageEffectProcedure = effectOrpcBase.sessions.queuedMessages.sendNow.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const nowMillis = yield* Clock.currentTimeMillis
	const { userId } = context.auth
	const operation = 'queued_messages.send_now'
	const observabilityContext = {
		sessionId: input.sessionId,
		queuedMessageId: input.queuedMessageId,
		userId,
	}

	const sendNowResult = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const [sessionToSendQueuedMessagesInto] = yield* tx.query(
					tx.client
						.select({
							id: sessions.id,
							status: sessions.status,
							task_id: sessions.task_id,
							resource_owner_user_id: sessions.resource_owner_user_id,
							created_by: sessions.created_by,
						})
						.from(sessions)
						.where(eq(sessions.id, input.sessionId))
						.limit(1)
						.for('no key update'),
				)

				if (!sessionToSendQueuedMessagesInto) return yield* new ORPCNotFoundError()

				yield* requirePromptQueueAccess(tx, { sessionId: input.sessionId, actorUserId: userId }, nowMillis)

				const [userSettingsRow] = yield* tx.query(
					tx.client
						.select({ prefer_batch_queue_delivery: userSettings.prefer_batch_queue_delivery })
						.from(userSettings)
						.where(eq(userSettings.user_id, sessionToSendQueuedMessagesInto.resource_owner_user_id))
						.limit(1),
				)
				const batchDelivery = userSettingsRow?.prefer_batch_queue_delivery ?? true
				const queuedMessageConditions = [
					eq(queuedMessages.resource_owner_user_id, sessionToSendQueuedMessagesInto.resource_owner_user_id),
					eq(queuedMessages.session_id, input.sessionId),
					eq(queuedMessages.status, 'pending'),
				]
				if (!batchDelivery) queuedMessageConditions.push(eq(queuedMessages.id, input.queuedMessageId))

				const queuedMessagesToDeliver = yield* tx.query(
					tx.client
						.select({
							id: queuedMessages.id,
							content: queuedMessages.content,
							user_id: queuedMessages.user_id,
							author_display_name: queuedMessages.author_display_name,
							multiplayer_prompting_active: queuedMessages.multiplayer_prompting_active,
							created_at: queuedMessages.created_at,
						})
						.from(queuedMessages)
						.where(and(...queuedMessageConditions))
						.orderBy(asc(queuedMessages.created_at)),
				)

				if (queuedMessagesToDeliver.length === 0) {
					return yield* new ORPCQueuedMessageSendFailedError({ data: { reason: 'already_delivered' } })
				}

				const isSessionCurrentlyActive = isSessionActive(sessionToSendQueuedMessagesInto.status)
				const now = BigInt(nowMillis)

				if (isSessionCurrentlyActive) {
					// Flag rows for interrupt delivery — the daemon report handler's
					// interrupt drain will deliver them as attributed conversation events.
					// No prompt write, no num_events bump; the drain handles both.
					yield* tx.query(
						tx.client
							.update(queuedMessages)
							.set({ deliver_on_interrupt: true })
							.where(
								inArray(
									queuedMessages.id,
									queuedMessagesToDeliver.map((r) => r.id),
								),
							),
					)
					yield* tx.query(
						tx.client
							.update(sessions)
							.set({
								status: 'interrupt_requested',
								archived: false,
								last_activity_at: now,
							})
							.where(eq(sessions.id, input.sessionId)),
					)
				} else {
					const promptForDaemonResume = buildAttributedPrompt(
						queuedMessagesToDeliver.map((row) => ({
							content: row.content,
							authorDisplayName: row.author_display_name,
							multiplayerPromptingActive: row.multiplayer_prompting_active,
						})),
					)

					yield* tx.query(
						tx.client.insert(conversationEvents).values(
							queuedMessagesToDeliver.map((queuedMessageToDeliver) => ({
								id: queuedMessageToDeliver.id,
								session_id: input.sessionId,
								resource_owner_user_id: sessionToSendQueuedMessagesInto.resource_owner_user_id,
								task_id: sessionToSendQueuedMessagesInto.task_id,
								event_type: 'message' as const,
								role: 'user' as const,
								content: queuedMessageToDeliver.content,
								user_id: queuedMessageToDeliver.user_id,
							})),
						),
					)

					yield* tx.query(
						tx.client
							.update(sessions)
							.set({
								status: 'resuming',
								error_message:
									sessionToSendQueuedMessagesInto.status === 'lost'
										? null
										: sql`${sessions.error_message}`,
								prompt: promptForDaemonResume,
								archived: false,
								last_activity_at: now,
								num_events: sql`${sessions.num_events} + ${queuedMessagesToDeliver.length}`,
							})
							.where(eq(sessions.id, input.sessionId)),
					)

					yield* tx.query(
						tx.client
							.update(queuedMessages)
							.set({ status: 'delivered', updated_at: now })
							.where(
								inArray(
									queuedMessages.id,
									queuedMessagesToDeliver.map((queuedMessageToDeliver) => queuedMessageToDeliver.id),
								),
							),
					)
				}

				const transactionId = yield* tx.run(() => getTxId(tx.client))
				yield* Effect.logInfo('Queued message sent now').pipe(
					Effect.annotateLogs({
						...observabilityContext,
						batchDelivery,
						operation,
						branch: isSessionCurrentlyActive ? 'flaggedForInterrupt' : 'deliveredNow',
					}),
				)
				return { success: true, transactionId }
			}),
		)
		.pipe(
			Effect.catchTags({
				PostgresDbQueryError: (error) =>
					Effect.logError('Failed to send queued message now', error).pipe(
						Effect.annotateLogs({ error_type: 'postgres_query', ...observabilityContext, operation }),
						Effect.andThen(Effect.fail(error)),
					),
				PostgresDbTransactionError: (error) =>
					Effect.logError('Failed to send queued message now transaction', error).pipe(
						Effect.annotateLogs({
							error_type: 'postgres_transaction',
							...observabilityContext,
							operation,
						}),
						Effect.andThen(Effect.fail(error)),
					),
			}),
			Effect.catchTags({
				SessionDoesNotExistError: () => Effect.fail(new ORPCNotFoundError()),
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return sendNowResult
})
