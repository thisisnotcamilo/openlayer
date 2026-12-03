import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sessions } from '@openlayer/db/tables/sessions'
import { and, eq } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { getTxId } from '../../../db/get-tx-id'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../effect-base'
import { ORPCNotFoundError } from '../../effect-errors'
import { requirePromptQueueAccess } from './queued-messages.access'

export const deleteQueuedMessageEffectProcedure = effectOrpcBase.sessions.queuedMessages.delete.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const nowMillis = yield* Clock.currentTimeMillis
	const { userId } = context.auth
	const operation = 'queued_messages.delete'
	const observabilityContext = {
		sessionId: input.sessionId,
		queuedMessageId: input.queuedMessageId,
		userId,
	}

	const result = yield* postgres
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

				if (!session) {
					return yield* new ORPCNotFoundError()
				}

				yield* requirePromptQueueAccess(
					tx,
					{ sessionId: input.sessionId, actorUserId: userId },
					Number(nowMillis),
				)

				const [deleted] = yield* tx.query(
					tx.client
						.delete(queuedMessages)
						.where(
							and(
								eq(queuedMessages.id, input.queuedMessageId),
								eq(queuedMessages.session_id, input.sessionId),
								eq(queuedMessages.status, 'pending'),
							),
						)
						.returning({ id: queuedMessages.id }),
				)

				if (!deleted) {
					return yield* new ORPCNotFoundError()
				}

				const transactionId = yield* tx.run(() => getTxId(tx.client))
				yield* Effect.logInfo('Queued message deleted').pipe(
					Effect.annotateLogs({ ...observabilityContext, operation }),
				)
				return { success: true, transactionId }
			}),
		)
		.pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				ORPCNotFoundError: () =>
					Effect.fail(
						errors.NOT_FOUND({ data: { message: 'Queued message not found or already delivered' } }),
					),
				ORPCForbiddenError: () =>
					Effect.fail(
						errors.FORBIDDEN({ data: { message: 'You do not have write access to this session' } }),
					),
				SessionDoesNotExistError: () =>
					Effect.fail(errors.NOT_FOUND({ data: { message: 'Session not found' } })),
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return result
})
