import { useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'
import { draftTasksQuery } from '@/lib/tasks/draftTasksQuery'

export interface TaskDraft {
	id: string
	name: string
	slug: string | null
	default_working_directory: string | null
	ticket_id: string | null
	ticket_description: string | null
	ticket_provider: string | null
	created_at: bigint | null
	updated_at: bigint | null
}

export function useDraftTasks(userId?: string | null): TaskDraft[] {
	const { tasksCollection } = useSync()
	const { data: draftTasks } = useLiveQuery(
		(q) => (userId ? draftTasksQuery(q, tasksCollection, userId) : undefined),
		[tasksCollection, userId],
	)

	return draftTasks ?? []
}
