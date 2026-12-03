import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { sql } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'

import { resolveOrgDefaultTaskShareLevel } from './organization-settings'

/** In an upsert's `returning`, true when the statement inserted the row rather than updating it. */
export const rowWasInserted = sql<boolean>`(xmax = 0)`

/**
 * Shares a new task with the team at the server's default level. Call it only when the task row was
 * just inserted: a later save, launch, or promotion of the same task must not bring back a share its
 * owner removed.
 */
export async function insertDefaultTeamShare(
	db: PgDatabase<PostgresJsQueryResultHKT>,
	task: { taskId: string; ownerUserId: string },
): Promise<void> {
	await db.insert(taskOrganizationAcl).values({
		task_id: task.taskId,
		resource_owner_user_id: task.ownerUserId,
		permission_level: await resolveOrgDefaultTaskShareLevel(db),
		granted_by: task.ownerUserId,
	})
}
