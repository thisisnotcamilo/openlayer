import { sessions } from '@openlayer/db/tables/sessions'
import { tasks } from '@openlayer/db/tables/tasks'
import { ORPCError } from '@orpc/server'
import { and, eq, inArray } from 'drizzle-orm'
import { Effect } from 'effect'

import { getTxId } from '../../../db/get-tx-id'
import { ACTIVE_SESSION_STATUSES } from '../../../db/session-statuses'
import { checkTaskWritePermission } from '../../../db/task-auth'
import { TaskDiffService } from '../../../effects/services/task-diff-durable-streams/task-diff-durable-streams.service'
import { logger } from '../../../logger'
import { apiBase, isOrganizationAdmin } from '../../base'

export const archiveTaskProcedure = apiBase.tasks.archive.handler(async ({ input, context, errors }) => {
	const { taskId, archived, cascadeToSessions } = input
	const userId = context.auth.userId
	const { services } = context
	const { db } = services

	// Same-org admins may force-archive tasks they neither own nor hold an ACL on.
	const isAdmin = isOrganizationAdmin(context.auth)

	try {
		const txResult = await db.transaction(async (tx) => {
			const taskCheck = await checkTaskWritePermission(tx, taskId, userId)
			if (!taskCheck.ok) {
				// checkTaskWritePermission returns `not_found` for a same-org task the
				// caller can't access (no owner/ACL match), so the admin bypass cannot
				// simply catch `permission_denied` — it must independently re-load the
				// task scoped to the caller's org to confirm it exists.
				if (isAdmin) {
					const [adminTask] = await tx
						.select({ id: tasks.id })
						.from(tasks)
						.where(eq(tasks.id, taskId))
						.limit(1)
					if (!adminTask) {
						throw errors.NOT_FOUND({ data: { message: 'Task not found' } })
					}
				} else if (taskCheck.reason === 'not_found') {
					throw errors.NOT_FOUND({ data: { message: 'Task not found' } })
				} else {
					throw errors.FORBIDDEN({ data: { message: 'Write permission required on task' } })
				}
			}

			await tx.update(tasks).set({ archived }).where(eq(tasks.id, taskId))

			let affectedSessionCount = 0
			if (cascadeToSessions) {
				if (archived) {
					const activeSessions = await tx
						.select({ id: sessions.id })
						.from(sessions)
						.where(and(eq(sessions.task_id, taskId), inArray(sessions.status, ACTIVE_SESSION_STATUSES)))

					if (activeSessions.length > 0) {
						await tx
							.update(sessions)
							.set({
								status: 'interrupt_requested',
								last_activity_at: BigInt(Date.now()),
							})
							.where(
								inArray(
									sessions.id,
									activeSessions.map((s) => s.id),
								),
							)
					}
				}

				const result = await tx
					.update(sessions)
					.set({ archived })
					.where(eq(sessions.task_id, taskId))
					.returning({ id: sessions.id })

				affectedSessionCount = result.length
			}

			const txid = await getTxId(tx)

			return { txid, affectedSessionCount }
		})

		if (archived) {
			context.services.effectRuntime.runFork(
				Effect.gen(function* () {
					const taskDiff = yield* TaskDiffService
					yield* taskDiff.deleteTaskDiffStreams({ taskId })
				}),
			)
		}

		return {
			transactionId: txResult.txid,
			success: true,
			affectedSessionCount: txResult.affectedSessionCount,
		}
	} catch (error: unknown) {
		if (error instanceof ORPCError) {
			throw error
		}
		logger.error(error, 'Failed to archive task')
		throw errors.INTERNAL_SERVER_ERROR({})
	}
})
