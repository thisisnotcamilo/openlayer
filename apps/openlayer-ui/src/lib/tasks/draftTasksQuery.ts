import { and, eq, type InitialQueryBuilder, not } from '@tanstack/react-db'

import type { useSync } from '@/components/providers/SyncProvider'

type TasksCollection = ReturnType<typeof useSync>['tasksCollection']

/** The drafts query as a function, so the TUI's parity check runs the web's own query (ADR-54). */
export function draftTasksQuery(q: InitialQueryBuilder, tasksCollection: TasksCollection, userId: string) {
	return q
		.from({ tasks: tasksCollection })
		.where(({ tasks }) =>
			and(eq(tasks.is_draft, true), not(eq(tasks.archived, true)), eq(tasks.resource_owner_user_id, userId)),
		)
		.select(({ tasks }) => ({
			id: tasks.id,
			name: tasks.name,
			slug: tasks.slug,
			default_working_directory: tasks.default_working_directory,
			ticket_id: tasks.ticket_id,
			ticket_description: tasks.ticket_description,
			ticket_provider: tasks.ticket_provider,
			created_at: tasks.created_at,
			updated_at: tasks.updated_at,
		}))
		.orderBy(({ tasks }) => tasks.updated_at, 'desc')
}
