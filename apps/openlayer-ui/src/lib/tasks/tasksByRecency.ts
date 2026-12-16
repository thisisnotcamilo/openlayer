import { activityMinute } from '@/lib/activitySorting'
import type { KanbanSessionInput } from '@/lib/kanban/columnEngine'
import { isTaskEligible, matchesTaskScope, type TaskScope } from '@/lib/tasks/taskScope'

export interface TaskWithActivity {
	id: string
	name: string
	created_at: bigint | null
	updated_at: bigint | null
	archived: boolean
	is_draft: boolean
	project_id: string | null
	default_working_directory: string | null
	resource_owner_user_id: string | null
	latestSessionActivity: bigint | null
	sessionCount: number
	workflowSessions: WorkflowSessionInput[]
}

type WorkflowSessionInput = Pick<KanbanSessionInput, 'archived' | 'labels' | 'last_activity_at'>

type TaskRecencyFilter =
	| { kind: 'all' }
	| { kind: 'owned-by'; userId: string | null | undefined }
	| { kind: 'owned-by-or-has-sessions-from'; userId: string | null | undefined }
	| { kind: 'scope'; scope: TaskScope }

export interface TasksByRecencyOptions {
	filter: TaskRecencyFilter
	limit?: number
	archived?: boolean
}

type RecencyTaskRow = Omit<TaskWithActivity, 'latestSessionActivity' | 'sessionCount' | 'workflowSessions'>

interface RecencySessionRow extends WorkflowSessionInput {
	task_id: string | null
	created_by: string | null
}

/**
 * The tasks the filter keeps, most recently active first. Pure, so the TUI's parity check runs
 * it (ADR-54); `taskRows` holds only the tasks whose `archived` equals `options.archived`.
 */
export function tasksByRecency(
	taskRows: readonly RecencyTaskRow[],
	sessionRows: readonly RecencySessionRow[],
	{ filter, archived = false, limit }: TasksByRecencyOptions,
): TaskWithActivity[] {
	const filterKind = filter.kind
	const scope = filter.kind === 'scope' ? filter.scope : undefined
	const userId = filter.kind === 'owned-by' || filter.kind === 'owned-by-or-has-sessions-from' ? filter.userId : null

	const sessionsByTaskId = new Map<string, Array<WorkflowSessionInput & { created_by: string | null }>>()
	for (const session of sessionRows) {
		if (!session.task_id) continue
		const bucket = sessionsByTaskId.get(session.task_id)
		const entry = {
			created_by: session.created_by,
			last_activity_at: session.last_activity_at,
			archived: session.archived,
			labels: session.labels,
		}
		if (bucket) bucket.push(entry)
		else sessionsByTaskId.set(session.task_id, [entry])
	}

	const rows: TaskWithActivity[] = []
	for (const task of taskRows) {
		const sessions = sessionsByTaskId.get(task.id) ?? []

		if (scope) {
			if (!isTaskEligible(task, scope)) continue
			if (
				!matchesTaskScope(
					task,
					sessions.map((session) => session.created_by),
					scope,
				)
			)
				continue
		} else {
			// Drafts live in the Drafts tab, but archived drafts stay visible in the
			// archive so users can see what they discarded.
			if (!archived && task.is_draft) continue

			if (filterKind === 'owned-by-or-has-sessions-from' && userId) {
				const isMine =
					task.resource_owner_user_id === userId || sessions.some((session) => session.created_by === userId)
				if (!isMine) continue
			} else if (filterKind === 'owned-by' && userId) {
				if (task.resource_owner_user_id !== userId) continue
			}
		}

		let latestSessionActivity: bigint | null = null
		for (const session of sessions) {
			const activity = session.last_activity_at
			if (activity === null || activity === undefined) continue
			if (latestSessionActivity === null || activity > latestSessionActivity) {
				latestSessionActivity = activity
			}
		}

		rows.push({ ...task, latestSessionActivity, sessionCount: sessions.length, workflowSessions: sessions })
	}

	// Activity-minute bucketing stabilizes order during parallel execution.
	rows.sort((a, b) => {
		const minuteA = activityMinute(a.latestSessionActivity ?? a.updated_at ?? 0)
		const minuteB = activityMinute(b.latestSessionActivity ?? b.updated_at ?? 0)
		if (minuteB !== minuteA) return minuteB - minuteA
		return Number(b.created_at) - Number(a.created_at)
	})

	return limit !== undefined && limit > 0 ? rows.slice(0, limit) : rows
}
