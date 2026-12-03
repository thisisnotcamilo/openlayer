import { taskUserSettings } from '@openlayer/db/tables/task-user-settings'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'

interface UpsertTaskUserSettingsForSessionParams {
	taskId: string
	userId: string
	workingDirectory: string
	hostId: string | null
	updateExistingDirectory: boolean
}

export async function upsertTaskUserSettingsForSession(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	params: UpsertTaskUserSettingsForSessionParams,
): Promise<void> {
	const updates: Partial<typeof taskUserSettings.$inferInsert> = {
		host_id: params.hostId,
		updated_at: BigInt(Date.now()),
	}
	if (params.updateExistingDirectory) updates.working_directory = params.workingDirectory
	await tx
		.insert(taskUserSettings)
		.values({
			task_id: params.taskId,
			user_id: params.userId,
			working_directory: params.workingDirectory,
			host_id: params.hostId,
		})
		.onConflictDoUpdate({
			target: [taskUserSettings.user_id, taskUserSettings.task_id],
			set: updates,
		})
}
