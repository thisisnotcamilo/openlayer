import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'

/** A task its owner shares for editing, so its sessions can invite these teammates to prompt. */
export async function seedPromptableTask(
	db: PostgresJsDatabase,
	input: { ownerUserId: string; prompterUserIds: readonly string[] },
): Promise<string> {
	const [task] = await db
		.insert(tasks)
		.values({ name: 'Multiplayer task', resource_owner_user_id: input.ownerUserId, created_by: input.ownerUserId })
		.returning({ id: tasks.id })
	if (!task) throw new Error('promptable task not seeded')
	if (input.prompterUserIds.length > 0) {
		await db.insert(taskUserAcl).values(
			input.prompterUserIds.map((subjectUserId) => ({
				task_id: task.id,
				subject_user_id: subjectUserId,
				resource_owner_user_id: input.ownerUserId,
				permission_level: 'edit' as const,
				granted_by: input.ownerUserId,
			})),
		)
	}
	return task.id
}
