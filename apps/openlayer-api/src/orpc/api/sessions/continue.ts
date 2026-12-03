import { isEffortSupported, isFastModeSupported } from '@openlayer/ai/config'
import { Access, hasAccess } from '@openlayer/db/authz'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { sessions } from '@openlayer/db/tables/sessions'
import { ORPCError } from '@orpc/server'
import { eq, sql } from 'drizzle-orm'

import { getTxId } from '../../../db/get-tx-id'
import { tryEnsureSessionStreamHydrated } from '../../../effects/services/durable-streams/streams'
import { getSessionAccessControlLevelForClassicProcedure } from '../../../lib/session-multiplayer-prompting-auth'
import { logger } from '../../../logger'
import { apiBase } from '../../base'

export const continueSessionProcedure = apiBase.sessions.continue.handler(async ({ input, context, errors }) => {
	const { sessionId, eventId, text, model, effort, fastMode, permissionsMode } = input
	const { services } = context
	const { db } = services
	const nowMillis = Date.now()

	try {
		const txResult = await db.transaction(async (tx) => {
			const [session] = await tx
				.select({
					id: sessions.id,
					task_id: sessions.task_id,
					resource_owner_user_id: sessions.resource_owner_user_id,
					created_by: sessions.created_by,
					status: sessions.status,
					coding_agent: sessions.coding_agent,
					provider: sessions.provider,
					model: sessions.model,
					effort: sessions.effort,
					fast_mode: sessions.fast_mode,
				})
				.from(sessions)
				.where(eq(sessions.id, sessionId))
				.limit(1)
				.for('no key update')

			if (!session) {
				throw errors.NOT_FOUND({ data: { message: 'Session not found' } })
			}

			const accessLevel = await getSessionAccessControlLevelForClassicProcedure(
				tx,
				{
					sessionId,
					actorUserId: context.auth.userId,
				},
				nowMillis,
			)
			if (accessLevel === Access.none) throw errors.NOT_FOUND({ data: { message: 'Session not found' } })
			if (!hasAccess(accessLevel, Access.prompt)) {
				throw errors.FORBIDDEN({ data: { message: 'Write permission required on session' } })
			}

			const validStatuses = ['ready_for_input', 'interrupted', 'failed', 'lost']
			if (!validStatuses.includes(session.status)) {
				throw errors.BAD_REQUEST({ data: { message: 'Session is not ready for input' } })
			}

			const effectiveModel = model ?? session.model
			const effectiveEffort = effort !== undefined ? effort : session.effort
			const effectiveFastMode = fastMode !== undefined ? fastMode : session.fast_mode

			if (!isEffortSupported(session.coding_agent, session.provider, effectiveModel, effectiveEffort)) {
				throw errors.BAD_REQUEST({
					data: {
						message: `effort=${effectiveEffort} not supported for ${session.coding_agent}/${session.provider}/${effectiveModel}`,
					},
				})
			}
			if (!isFastModeSupported(session.coding_agent, session.provider, effectiveModel, effectiveFastMode)) {
				throw errors.BAD_REQUEST({
					data: {
						message: `fastMode not supported for ${session.coding_agent}/${session.provider}/${effectiveModel}`,
					},
				})
			}

			await tx
				.update(sessions)
				.set({
					status: 'resuming',
					error_message: null,
					error_reason: null,
					model: effectiveModel,
					effort: effectiveEffort ?? null,
					fast_mode: effectiveFastMode ?? false,
					permissions_mode: permissionsMode,
					archived: false,
					last_activity_at: BigInt(nowMillis),
					num_events: sql`${sessions.num_events} + 1`,
					prompt: text,
				})
				.where(eq(sessions.id, sessionId))

			const conversationEventValues: typeof conversationEvents.$inferInsert = {
				session_id: sessionId,
				resource_owner_user_id: session.resource_owner_user_id,
				task_id: session.task_id,
				event_type: 'message',
				role: 'user',
				content: text,
				user_id: context.auth.userId,
			}
			if (eventId) conversationEventValues.id = eventId
			await tx.insert(conversationEvents).values(conversationEventValues)

			const txid = await getTxId(tx)
			return { success: true, txid }
		})

		await tryEnsureSessionStreamHydrated(sessionId, db, 'continue')

		return {
			success: txResult.success,
			transactionId: txResult.txid,
		}
	} catch (error: unknown) {
		if (error instanceof ORPCError) {
			throw error
		}
		logger.error(error, 'Failed to continue session')
		throw errors.INTERNAL_SERVER_ERROR()
	}
})
