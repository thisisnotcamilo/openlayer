import { Access, hasAccess } from '@openlayer/db/authz'
import type { SessionStatus } from '@openlayer/db/tables/sessions'
import { sessions } from '@openlayer/db/tables/sessions'
import { eq } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { getTxId } from '../../../db/get-tx-id'
import { ACTIVE_SESSION_STATUSES } from '../../../db/session-statuses'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { getSessionPromptingAccess } from '../../../lib/session-multiplayer-prompting-auth'
import { effectOrpcBase } from '../../effect-base'
import { ORPCBadRequestError, ORPCForbiddenError, ORPCNotFoundError } from '../../effect-errors'

export const interruptSessionProcedure = effectOrpcBase.sessions.interrupt.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const nowMillis = yield* Clock.currentTimeMillis
	const { sessionId } = input
	const { userId } = context.auth
	const operation = 'sessions.interrupt'
	const observabilityContext = { sessionId, userId }

	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const [session] = yield* tx.query(
					tx.client
						.select({
							id: sessions.id,
							task_id: sessions.task_id,
							resource_owner_user_id: sessions.resource_owner_user_id,
							created_by: sessions.created_by,
							status: sessions.status,
						})
						.from(sessions)
						.where(eq(sessions.id, sessionId))
						.limit(1)
						.for('no key update'),
				)

				if (!session) return yield* new ORPCNotFoundError()

				const { accessLevel } = yield* getSessionPromptingAccess(
					tx,
					{ sessionId, actorUserId: userId },
					nowMillis,
				)
				if (accessLevel === Access.none) return yield* new ORPCNotFoundError()
				if (!hasAccess(accessLevel, Access.prompt)) {
					return yield* new ORPCForbiddenError()
				}

				if (!ACTIVE_SESSION_STATUSES.includes(session.status as SessionStatus)) {
					return yield* new ORPCBadRequestError()
				}

				yield* tx.query(
					tx.client
						.update(sessions)
						.set({
							status: 'interrupt_requested',
							archived: false,
							last_activity_at: BigInt(nowMillis),
						})
						.where(eq(sessions.id, sessionId)),
				)

				const txid = yield* tx.run(() => getTxId(tx.client))
				yield* Effect.logInfo('sessions.interrupt completed').pipe(Effect.annotateLogs(observabilityContext))
				return { success: true, transactionId: txid }
			}),
		)
		.pipe(
			Effect.catchTags({
				PostgresDbQueryError: (error) =>
					Effect.logError('sessions.interrupt failed', error).pipe(
						Effect.annotateLogs({ error_type: 'postgres_query', ...observabilityContext, operation }),
						Effect.andThen(Effect.fail(error)),
					),
				PostgresDbTransactionError: (error) =>
					Effect.logError('sessions.interrupt transaction failed', error).pipe(
						Effect.annotateLogs({ error_type: 'postgres_transaction', ...observabilityContext, operation }),
						Effect.andThen(Effect.fail(error)),
					),
			}),
			Effect.catchTag('SessionDoesNotExistError', () => Effect.fail(new ORPCNotFoundError())),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)
})
