import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { and, eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { getTransactionId, requireTaskReadPermissionForUpdate } from '../../../../effects/services/postgres/helpers'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../../effect-base'

export const updateUserSharingProcedure = effectOrpcBase.sharing.user.update.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { taskId, subjectUserId, permissionLevel } = input
	const { userId } = context.auth

	const result = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const task = yield* requireTaskReadPermissionForUpdate(tx, { taskId, userId })

				if (task.resource_owner_user_id !== userId) {
					return yield* Effect.fail(
						errors.FORBIDDEN({ data: { message: 'Only task owner can manage user permissions' } }),
					)
				}

				const transactionId = yield* getTransactionId(tx)

				if (permissionLevel !== null) {
					const [acl] = yield* tx.query(
						tx.client
							.insert(taskUserAcl)
							.values({
								task_id: taskId,
								subject_user_id: subjectUserId,
								resource_owner_user_id: task.resource_owner_user_id,
								permission_level: permissionLevel,
								granted_by: userId,
							})
							.onConflictDoUpdate({
								target: [taskUserAcl.subject_user_id, taskUserAcl.task_id],
								set: {
									permission_level: permissionLevel,
									granted_by: userId,
									resource_owner_user_id: task.resource_owner_user_id,
								},
							})
							.returning(),
					)

					return { transactionId, acl: acl ?? null }
				}

				yield* tx.query(
					tx.client
						.delete(taskUserAcl)
						.where(and(eq(taskUserAcl.task_id, taskId), eq(taskUserAcl.subject_user_id, subjectUserId))),
				)

				return { transactionId, acl: null }
			}),
		)
		.pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				// Read permission missing maps to NOT_FOUND to avoid leaking existence
				TaskNotFoundError: () => Effect.fail(errors.NOT_FOUND({ data: { message: 'Task not found' } })),
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	yield* Effect.logInfo('User sharing updated').pipe(
		Effect.annotateLogs({ taskId, subjectUserId, permissionLevel, userId }),
	)

	return result
})
