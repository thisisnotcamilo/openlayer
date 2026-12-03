import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { sessions } from '@openlayer/db/tables/sessions'
import { and, eq, inArray } from 'drizzle-orm'
import { Effect } from 'effect'

import { rejectPendingApprovals } from '../../../db/reject-pending-approvals'
import { ACTIVE_SESSION_STATUSES } from '../../../db/session-statuses'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBaseOpenBelowVersionFloor } from '../../effect-base'

export const shutdownEffectProcedure = effectOrpcDaemonBaseOpenBelowVersionFloor.hosts.shutdown.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { hostId, reason } = input
	const { userId, hostId: authHostId } = context.auth

	if (hostId !== authHostId) {
		return yield* Effect.fail(errors.FORBIDDEN())
	}

	const now = BigInt(Date.now())
	const errorMessage = reason ?? 'Session failed due to daemon shutdown'

	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const failedSessions = yield* tx.query(
					tx.client
						.update(sessions)
						.set({
							status: 'failed',
							error_message: errorMessage,
							updated_at: now,
						})
						.where(
							and(
								eq(sessions.host_id, hostId),
								eq(sessions.created_by, userId),
								inArray(sessions.status, ACTIVE_SESSION_STATUSES),
							),
						)
						.returning({ id: sessions.id }),
				)
				const interruptedSessions = yield* tx.query(
					tx.client
						.update(sessions)
						.set({ status: 'interrupted', updated_at: now })
						.where(
							and(
								eq(sessions.host_id, hostId),
								eq(sessions.created_by, userId),
								eq(sessions.status, 'interrupt_requested'),
							),
						)
						.returning({ id: sessions.id }),
				)

				const affectedSessionIds = [...failedSessions, ...interruptedSessions].map((s) => s.id)
				if (affectedSessionIds.length > 0) {
					yield* tx.run(() =>
						rejectPendingApprovals(tx.client as never, {
							sessionIds: affectedSessionIds,
							hostId,
							comment: 'Daemon shutdown',
						}),
					)
				}

				yield* tx.query(
					tx.client
						.update(onlineHosts)
						.set({ status: 'offline' })
						.where(and(eq(onlineHosts.host_id, hostId), eq(onlineHosts.user_id, userId))),
				)

				return {
					success: true as const,
					sessionsUpdated: failedSessions.length + interruptedSessions.length,
				}
			}),
		)
		.pipe(
			Effect.tap((result) =>
				Effect.logInfo('Host shutdown processed').pipe(
					Effect.annotateLogs({
						hostId,
						sessionsUpdated: result.sessionsUpdated,
					}),
				),
			),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)
})
