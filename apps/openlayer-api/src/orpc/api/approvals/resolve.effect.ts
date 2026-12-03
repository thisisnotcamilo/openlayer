import { Access, hasAccess } from '@openlayer/db/authz'
import { approvals } from '@openlayer/db/tables/approvals'
import { sessions } from '@openlayer/db/tables/sessions'
import { and, count, eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { getTransactionId } from '../../../effects/services/postgres/helpers'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { getSessionAccessControlLevel } from '../../../lib/session-multiplayer-prompting-auth'
import { effectOrpcBase } from '../../effect-base'

export const resolveApprovalEffectProcedure = effectOrpcBase.approvals.resolve.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId } = context.auth
	const { approvalId, decision, comment, appliedSuggestions } = input
	const nowMillis = Date.now()

	const result = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const [pendingApproval] = yield* tx.query(
					tx.client
						.select({
							id: approvals.id,
							status: approvals.status,
							session_id: approvals.session_id,
							host_id: approvals.host_id,
							task_id: approvals.task_id,
							resource_owner_user_id: approvals.resource_owner_user_id,
							created_by: sessions.created_by,
						})
						.from(approvals)
						.innerJoin(sessions, eq(approvals.session_id, sessions.id))
						.where(eq(approvals.id, approvalId)),
				)

				if (!pendingApproval) {
					return yield* Effect.fail(errors.NOT_FOUND())
				}

				const sessionId = pendingApproval.session_id
				if (!sessionId) {
					return yield* Effect.fail(
						errors.INTERNAL_SERVER_ERROR({ data: { message: 'approval is missing session_id' } }),
					)
				}

				const accessLevel = yield* getSessionAccessControlLevel(
					tx,
					{ sessionId, actorUserId: userId },
					nowMillis,
				)
				if (accessLevel === Access.none) return yield* Effect.fail(errors.NOT_FOUND())
				if (!hasAccess(accessLevel, Access.prompt)) {
					return yield* Effect.fail(errors.FORBIDDEN())
				}

				// Idempotent: if already resolved, return success to prevent client-side errors
				if (pendingApproval.status !== 'pending') {
					const txid = yield* getTransactionId(tx)
					return { success: true, txid }
				}

				const resolvedComment =
					decision === 'deny' && comment
						? `The user denied this tool call with feedback: ${comment}`
						: (comment ?? null)
				yield* tx.query(
					tx.client
						.update(approvals)
						.set({
							status: decision === 'approve' ? 'approved' : 'denied',
							comment: resolvedComment,
							responded_at: BigInt(nowMillis),
							approved_by_user_id: userId,
							applied_suggestions: decision === 'approve' ? (appliedSuggestions ?? null) : null,
						})
						.where(eq(approvals.id, approvalId)),
				)

				const [pendingResult] = yield* tx.query(
					tx.client
						.select({ count: count() })
						.from(approvals)
						.where(and(eq(approvals.session_id, sessionId), eq(approvals.status, 'pending'))),
				)

				if (pendingResult && pendingResult.count === 0) {
					yield* tx.query(
						tx.client
							.update(sessions)
							.set({
								status: 'running',
								last_activity_at: BigInt(nowMillis),
							})
							.where(eq(sessions.id, sessionId)),
					)
				}

				const txid = yield* getTransactionId(tx)
				return { success: true, txid }
			}),
		)
		.pipe(
			Effect.tap(({ success }) =>
				Effect.logInfo('Approval resolved').pipe(
					Effect.annotateLogs({ approvalId, decision, success, userId }),
				),
			),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				SessionDoesNotExistError: () => Effect.fail(errors.NOT_FOUND()),
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return {
		success: result.success,
		transactionId: result.txid,
	}
})
