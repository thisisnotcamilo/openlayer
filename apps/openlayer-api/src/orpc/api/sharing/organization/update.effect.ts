import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { getTransactionId, requireTaskReadPermissionForUpdate } from '../../../../effects/services/postgres/helpers'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../../effect-base'

export const updateOrgSharingProcedure = effectOrpcBase.sharing.organization.update.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { taskId, permissionLevel } = input
	const { userId } = context.auth

	return yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const task = yield* requireTaskReadPermissionForUpdate(tx, { taskId, userId })

				if (task.resource_owner_user_id !== userId) {
					return yield* Effect.fail(
						errors.FORBIDDEN({ data: { message: 'Only task owner can manage sharing' } }),
					)
				}

				const transactionId = yield* getTransactionId(tx)

				if (permissionLevel !== null) {
					const [acl] = yield* tx.query(
						tx.client
							.insert(taskOrganizationAcl)
							.values({
								task_id: taskId,
								resource_owner_user_id: task.resource_owner_user_id,
								permission_level: permissionLevel,
								granted_by: userId,
							})
							.onConflictDoUpdate({
								target: [taskOrganizationAcl.task_id],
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

				yield* tx.query(tx.client.delete(taskOrganizationAcl).where(eq(taskOrganizationAcl.task_id, taskId)))

				return { transactionId, acl: null }
			}),
		)
		.pipe(
			Effect.tap((result) =>
				Effect.logInfo('Organization sharing updated').pipe(
					Effect.annotateLogs({
						taskId,
						userId,
						permissionLevel,
						transactionId: result.transactionId,
					}),
				),
			),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				TaskNotFoundError: () => Effect.fail(errors.NOT_FOUND({ data: { message: 'Task not found' } })),
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)
})
