import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sessions } from '@openlayer/db/tables/sessions'
import { and, eq } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { getTxId } from '../../../db/get-tx-id'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../effect-base'
import { ORPCNotFoundError, ORPCQueuedMessageUpdateFailedError } from '../../effect-errors'
import { requirePromptQueueAccess } from './queued-messages.access'

export const updateQueuedMessageEffectProcedure = effectOrpcBase.sessions.queuedMessages.update.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const nowMillis = yield* Clock.currentTimeMillis
	const { userId } = context.auth
	const operation = 'queued_messages.update'
	const observabilityContext = {
		sessionId: input.sessionId,
		queuedMessageId: input.queuedMessageId,
		userId,
	}

	const updateResult = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const [session] = yield* tx.query(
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
						.limit(1),
				)

				if (!session) return yield* new ORPCNotFoundError()

				yield* requirePromptQueueAccess(tx, { sessionId: input.sessionId, actorUserId: userId }, nowMillis)

				const [updated] = yield* tx.query(
					tx.client
						.update(queuedMessages)
						.set({ content: input.text })
						.where(
							and(
								eq(queuedMessages.id, input.queuedMessageId),
								eq(queuedMessages.session_id, input.sessionId),
								eq(queuedMessages.status, 'pending'),
							),
						)
						.returning({ id: queuedMessages.id }),
				)

				if (!updated) {
					const [existing] = yield* tx.query(
						tx.client
							.select({ id: queuedMessages.id })
							.from(queuedMessages)
							.where(
								and(
									eq(queuedMessages.id, input.queuedMessageId),
									eq(queuedMessages.session_id, input.sessionId),
								),
							)
							.limit(1),
					)

					if (existing) {
						return yield* new ORPCQueuedMessageUpdateFailedError({
							data: { reason: 'already_delivered' },
						})
					}
					return yield* new ORPCNotFoundError()
				}

				const transactionId = yield* tx.run(() => getTxId(tx.client))
				yield* Effect.logInfo('Queued message updated').pipe(
					Effect.annotateLogs({ ...observabilityContext, operation }),
				)
				return { success: true, transactionId }
			}),
		)
		.pipe(
			Effect.catchTags({
				PostgresDbQueryError: (error) =>
					Effect.logError('Failed to update queued message', error).pipe(
						Effect.annotateLogs({ error_type: 'postgres_query', ...observabilityContext, operation }),
						Effect.andThen(Effect.fail(error)),
					),
				PostgresDbTransactionError: (error) =>
					Effect.logError('Failed to update queued message transaction', error).pipe(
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

	return updateResult
})
