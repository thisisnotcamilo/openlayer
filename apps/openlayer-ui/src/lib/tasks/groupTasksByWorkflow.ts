import { assignColumn, type ColumnId, KANBAN_COLUMN_DEFS, type KanbanSessionInput } from '@/lib/kanban/columnEngine'

export interface GroupableTask {
	id: string
	is_draft?: boolean | null
	workflowSessions: KanbanSessionInput[]
}

export interface TaskGroup {
	id: ColumnId
	title: string
	taskIds: string[]
}

export function groupTasksByWorkflow(tasks: GroupableTask[]): TaskGroup[] {
	const taskIdsByColumn = new Map<ColumnId, string[]>()
	for (const def of KANBAN_COLUMN_DEFS) {
		taskIdsByColumn.set(def.id, [])
	}

	for (const task of tasks) {
		const columnId = assignColumn({ is_draft: task.is_draft ?? false }, task.workflowSessions)
		taskIdsByColumn.get(columnId)?.push(task.id)
	}

	return KANBAN_COLUMN_DEFS.map((def) => ({
		id: def.id,
		title: def.title,
		taskIds: taskIdsByColumn.get(def.id) ?? [],
	})).reverse()
}
