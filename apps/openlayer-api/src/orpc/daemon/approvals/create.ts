import { lockSessionDaemonRuns } from '@openlayer/db/authz'
import { approvals } from '@openlayer/db/tables/approvals'
import { sessions } from '@openlayer/db/tables/sessions'
import { eq } from 'drizzle-orm'

import { getTxId } from '../../../db/get-tx-id'
import { stripNullBytes } from '../../../lib/strip-null-bytes'
import { logger } from '../../../logger'
import { daemonBase } from '../../base'

export const createApprovalProcedure = daemonBase.approvals.create.handler(async ({ input, context, errors }) => {
	const { sessionId, toolName, toolUseId, agentId } = input
	const toolInput = stripNullBytes(input.toolInput)
	const suggestions = stripNullBytes(input.suggestions)
	const { userId, hostId } = context.auth
	const { services } = context
	const { db } = services

	try {
		const txResult = await db.transaction(async (tx) => {
			const session = await lockSessionDaemonRuns(tx, sessionId, { userId, hostId }, Date.now(), [
				'task_id',
				'resource_owner_user_id',
			])

			if (!session) {
				throw errors.NOT_FOUND()
			}

			const [approval] = await tx
				.insert(approvals)
				.values({
					session_id: sessionId,
					user_id: userId,
					host_id: hostId,
					resource_owner_user_id: session.resource_owner_user_id,
					task_id: session.task_id,
					tool_name: toolName,
					tool_input: toolInput,
					tool_use_id: toolUseId,
					agent_id: agentId,
					suggestions: suggestions,
					status: 'pending',
				})
				.returning({ id: approvals.id })

			if (!approval) {
				throw new Error('Failed to create approval')
			}

			await tx
				.update(sessions)
				.set({
					status: 'needs_approval',
					last_activity_at: BigInt(Date.now()),
				})
				.where(eq(sessions.id, sessionId))

			const txid = await getTxId(tx)
			return { approvalId: approval.id, txid }
		})

		return {
			approvalId: txResult.approvalId,
			transactionId: txResult.txid,
		}
	} catch (error: unknown) {
		logger.error(error, 'Failed to create approval')
		throw error
	}
})
