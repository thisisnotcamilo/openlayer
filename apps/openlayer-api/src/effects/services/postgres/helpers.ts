import { Access, hasAccess } from '@openlayer/db/authz'
import { tasks } from '@openlayer/db/tables/tasks'
import { eq, sql } from 'drizzle-orm'
import { Effect } from 'effect'

import { getTaskWithEffectivePermissions, maybeGetTaskWithAuthCheck } from '../../../db/task-auth'
import type { PostgresTransaction } from './postgres-db.service'
import { TaskNotFoundError, TaskPermissionDeniedError } from './task.errors'

export function getTransactionId(tx: PostgresTransaction) {
	return tx
		.query(tx.client.execute<{ txid: string }>(sql`SELECT pg_current_xact_id()::text as txid`))
		.pipe(Effect.map(([row]) => row?.txid ?? ''))
}

export function requireTaskReadPermission(tx: PostgresTransaction, params: { taskId: string; userId: string }) {
	return Effect.gen(function* () {
		const task = yield* tx.run(() => maybeGetTaskWithAuthCheck(tx.client, params.taskId, params.userId))
		if (!task) {
			return yield* Effect.fail(new TaskNotFoundError({ taskId: params.taskId }))
		}
		return task
	})
}

export function requireTaskReadPermissionForUpdate(
	tx: PostgresTransaction,
	params: { taskId: string; userId: string },
) {
	return Effect.gen(function* () {
		yield* tx.query(
			tx.client
				.select({ id: tasks.id })
				.from(tasks)
				.where(eq(tasks.id, params.taskId))
				.limit(1)
				.for('no key update'),
		)
		return yield* requireTaskReadPermission(tx, params)
	})
}

/** Locks the task row, so a write that copies the task's owner sees the current one. */
export function requireTaskAccess(
	tx: PostgresTransaction,
	params: { taskId: string; userId: string },
	required: Access,
) {
	return Effect.gen(function* () {
		const task = yield* tx.run(() =>
			getTaskWithEffectivePermissions(tx.client, params.taskId, params.userId, {
				lockForUpdate: true,
			}),
		)
		if (!task) {
			return yield* Effect.fail(new TaskNotFoundError({ taskId: params.taskId }))
		}
		if (!hasAccess(task.access, required)) {
			return yield* Effect.fail(
				new TaskPermissionDeniedError({
					taskId: params.taskId,
					userId: params.userId,
					required,
					actual: task.access,
				}),
			)
		}
		return task
	})
}
