import { sessions } from '@openlayer/db/tables/sessions'
import { ORPCError } from '@orpc/server'

import { getTxId } from '../../../db/get-tx-id'
import { validateHostOwnership } from '../../../db/host-auth'
import { checkTaskWritePermission } from '../../../db/task-auth'
import { upsertTaskUserSettingsForSession } from '../../../db/upsert-task-user-settings-for-session'
import { tryEnsureSessionStreamHydrated } from '../../../effects/services/durable-streams/streams'
import { logger } from '../../../logger'
import { apiBase } from '../../base'

export const createSessionProcedure = apiBase.sessions.create.handler(async ({ input, context, errors }) => {
	const {
		id,
		taskId,
		title,
		prompt,
		workingDirectory,
		hostId,
		codingAgent,
		provider,
		model,
		permissionsMode,
		status,
		updateTaskDefaultWorkingDirectory,
	} = input
	const { services } = context
	const { db } = services

	try {
		const txResult = await db.transaction(async (tx) => {
			let resourceOwnerUserId = context.auth.userId
			if (taskId) {
				const taskCheck = await checkTaskWritePermission(tx, taskId, context.auth.userId)
				if (!taskCheck.ok) {
					if (taskCheck.reason === 'not_found') {
						throw errors.NOT_FOUND({ data: { message: 'Task not found' } })
					}
					throw errors.FORBIDDEN({ data: { message: 'Write permission required on task' } })
				}
				resourceOwnerUserId = taskCheck.task.resource_owner_user_id ?? context.auth.userId
			}

			if (hostId) {
				const hostValid = await validateHostOwnership(tx, hostId, context.auth.userId)
				if (!hostValid) {
					throw errors.FORBIDDEN({ data: { message: 'Host not found or not owned by user' } })
				}
			}

			const sessionValues: typeof sessions.$inferInsert = {
				task_id: taskId ?? null,
				status,
				title,
				prompt,
				coding_agent: codingAgent,
				provider,
				model,
				working_directory: workingDirectory.trim(),
				host_id: hostId ?? '',
				permissions_mode: permissionsMode,
				created_by: context.auth.userId,
				resource_owner_user_id: resourceOwnerUserId,
				num_events: 0,
			}
			if (id) sessionValues.id = id
			const [result] = await tx.insert(sessions).values(sessionValues).returning()

			if (!result) {
				throw errors.INTERNAL_SERVER_ERROR({ data: { message: 'Unable to insert session' } })
			}

			if (taskId && resourceOwnerUserId !== context.auth.userId) {
				await upsertTaskUserSettingsForSession(tx, {
					taskId,
					userId: context.auth.userId,
					workingDirectory: workingDirectory.trim(),
					hostId: hostId ?? null,
					updateExistingDirectory: updateTaskDefaultWorkingDirectory ?? false,
				})
			}

			const txid = await getTxId(tx)

			return {
				session: result,
				txid,
			}
		})

		await tryEnsureSessionStreamHydrated(txResult.session.id, db, 'create')

		return {
			transactionId: txResult.txid,
			session: txResult.session,
		}
	} catch (error: unknown) {
		if (error instanceof ORPCError) {
			throw error
		}
		logger.error(error, 'Failed to create draft session')
		throw errors.INTERNAL_SERVER_ERROR({})
	}
})
