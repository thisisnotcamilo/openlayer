import type { KanbanColumns } from '@openlayer/ui/components/kanban'
import type { SessionLabel } from '@openlayer/ui/components/session-label-badge'

import {
	buildKanbanColumns,
	type BuildKanbanColumnsInput,
	type KanbanSessionInput,
	type KanbanTaskInput,
} from '@/lib/kanban/columnEngine'
import { isTaskEligibleForBoard, matchesTaskScope, type TaskScope } from '@/lib/tasks/taskScope'

interface BoardTaskRow {
	id: string
	name: string
	created_at: bigint | null
	archived: boolean
	is_draft: boolean | null
	resource_owner_user_id: string | null
}

interface BoardSessionRow {
	id: string
	task_id: string | null
	created_by: string | null
	resource_owner_user_id: string | null
	labels: unknown
	archived: boolean | null
	last_activity_at: bigint | null
	status: string | null
}

/** Each task's sessions, most recently active first. */
export function groupSessionsByTaskId<Row extends BoardSessionRow>(sessions: readonly Row[]): Map<string, Row[]> {
	const map = new Map<string, Row[]>()
	for (const session of sessions) {
		if (!session.task_id) continue
		const taskSessions = map.get(session.task_id) ?? []
		taskSessions.push(session)
		map.set(session.task_id, taskSessions)
	}

	for (const taskSessions of map.values()) {
		taskSessions.sort((a, b) => {
			const aActivity = a.last_activity_at ?? 0n
			const bActivity = b.last_activity_at ?? 0n
			return aActivity === bActivity ? 0 : aActivity > bActivity ? -1 : 1
		})
	}

	return map
}

/** The board for one scope. Pure, so the TUI's parity check runs it (ADR-54). */
export function buildScopedKanbanColumns(input: {
	taskRows: readonly BoardTaskRow[]
	sessionsByTaskId: ReadonlyMap<string, readonly BoardSessionRow[]>
	scope: TaskScope
	unreadSessionIds: Set<string>
	resolveOwner: BuildKanbanColumnsInput['resolveOwner']
}): KanbanColumns {
	const { taskRows, sessionsByTaskId, scope } = input
	const visibleTaskRows = taskRows.filter((task) => {
		if (!isTaskEligibleForBoard(task, scope)) return false
		return matchesTaskScope(
			task,
			(sessionsByTaskId.get(task.id) ?? []).map((session) => session.created_by),
			scope,
		)
	})

	const tasks: KanbanTaskInput[] = visibleTaskRows.map((task) => ({
		id: task.id,
		name: task.name,
		created_at: task.created_at,
		is_draft: task.is_draft ?? false,
		resource_owner_user_id: task.resource_owner_user_id,
		sessions: (sessionsByTaskId.get(task.id) ?? []).map(
			(s): KanbanSessionInput => ({
				id: s.id,
				archived: s.archived ?? false,
				labels: (s.labels as SessionLabel[] | null) ?? null,
				last_activity_at: s.last_activity_at,
				resource_owner_user_id: s.resource_owner_user_id,
				status: s.status,
			}),
		),
	}))

	return buildKanbanColumns({
		tasks,
		unreadSessionIds: input.unreadSessionIds,
		resolveOwner: input.resolveOwner,
	})
}
