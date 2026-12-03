import { Access, hasAccess, loadTaskAccess, tasksVisibleTo } from '@openlayer/db/authz'
import { tasks } from '@openlayer/db/tables/tasks'
import { and, eq } from 'drizzle-orm'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'

export type TaskWithAuth = {
	id: string
	slug: string | null
	resource_owner_user_id: string
	default_working_directory: string | null
	auto_advance_questions_to_research: boolean
	auto_advance_research_to_design: boolean
	auto_advance_plan_to_worktree: boolean
	auto_advance_worktree_to_implementation: boolean
	auto_advance_implementation_to_pr: boolean
	ticket_provider: typeof tasks.$inferSelect.ticket_provider
	github_connection_id: string | null
	ticket_repository_id: string | null
}

const taskWithAuthColumns = {
	id: tasks.id,
	slug: tasks.slug,
	resource_owner_user_id: tasks.resource_owner_user_id,
	default_working_directory: tasks.default_working_directory,
	auto_advance_questions_to_research: tasks.auto_advance_questions_to_research,
	auto_advance_research_to_design: tasks.auto_advance_research_to_design,
	auto_advance_plan_to_worktree: tasks.auto_advance_plan_to_worktree,
	auto_advance_worktree_to_implementation: tasks.auto_advance_worktree_to_implementation,
	auto_advance_implementation_to_pr: tasks.auto_advance_implementation_to_pr,
	ticket_provider: tasks.ticket_provider,
	github_connection_id: tasks.github_connection_id,
	ticket_repository_id: tasks.ticket_repository_id,
}

type TaskWithEffectivePermissions = TaskWithAuth & {
	access: Exclude<Access, 'none'>
}

export async function maybeGetTaskWithAuthCheck(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	taskId: string,
	userId: string,
): Promise<TaskWithAuth | null> {
	const [task] = await tx
		.select(taskWithAuthColumns)
		.from(tasks)
		.where(and(eq(tasks.id, taskId), tasksVisibleTo({ userId })))
		.limit(1)

	return task ?? null
}

export async function getTaskWithEffectivePermissions(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	taskId: string,
	userId: string,
	options?: { lockForUpdate?: boolean },
): Promise<TaskWithEffectivePermissions | null> {
	const taskQuery = tx.select(taskWithAuthColumns).from(tasks).where(eq(tasks.id, taskId)).limit(1)
	const [task] = await (options?.lockForUpdate ? taskQuery.for('no key update') : taskQuery)

	if (!task) return null

	const access = await loadTaskAccess(tx, taskId, userId)
	if (access === Access.none) return null
	return { ...task, access }
}

type TaskWriteCheckResult =
	| { ok: true; task: TaskWithAuth }
	| { ok: false; reason: 'not_found' }
	| { ok: false; reason: 'permission_denied' }

export async function checkTaskWritePermission(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	taskId: string,
	userId: string,
): Promise<TaskWriteCheckResult> {
	const task = await getTaskWithEffectivePermissions(tx, taskId, userId, {
		lockForUpdate: true,
	})
	if (!task) {
		return { ok: false, reason: 'not_found' }
	}
	if (!hasAccess(task.access, Access.prompt)) {
		return { ok: false, reason: 'permission_denied' }
	}
	return { ok: true, task }
}

/**
 * Daemon-side callers are already gated by host_id match. API-side callers use
 * canWriteSession, which also requires created_by.
 */
async function canWriteTaskForSession(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	session: { task_id: string | null; resource_owner_user_id: string },
	userId: string,
): Promise<boolean> {
	if (session.task_id) {
		const task = await getTaskWithEffectivePermissions(tx, session.task_id, userId)
		return task !== null && hasAccess(task.access, Access.prompt)
	}
	return session.resource_owner_user_id === userId
}

export async function canWriteSession(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	session: { task_id: string | null; resource_owner_user_id: string; created_by: string },
	userId: string,
): Promise<boolean> {
	if (session.created_by !== userId) {
		return false
	}
	return canWriteTaskForSession(tx, session, userId)
}

type SessionWriteCheckResult =
	| { ok: true }
	| { ok: false; reason: 'not_found' }
	| { ok: false; reason: 'permission_denied' }

/** not_found means no read access, so the caller returns 404 to hide the session's existence. */
export async function checkSessionWritePermission(
	tx: PgDatabase<PostgresJsQueryResultHKT>,
	session: { task_id: string | null; resource_owner_user_id: string; created_by: string },
	userId: string,
): Promise<SessionWriteCheckResult> {
	if (!session.task_id) {
		if (session.resource_owner_user_id === userId && session.created_by === userId) {
			return { ok: true }
		}
		if (session.resource_owner_user_id !== userId) {
			return { ok: false, reason: 'not_found' }
		}
		return { ok: false, reason: 'permission_denied' }
	}

	const task = await getTaskWithEffectivePermissions(tx, session.task_id, userId)

	if (!task) {
		return { ok: false, reason: 'not_found' }
	}

	if (!hasAccess(task.access, Access.prompt) || session.created_by !== userId) {
		return { ok: false, reason: 'permission_denied' }
	}

	return { ok: true }
}
