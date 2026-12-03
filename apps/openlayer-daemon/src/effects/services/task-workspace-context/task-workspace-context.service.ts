import type { TaskWorkspaceContext as TaskWorkspaceContextRecord } from '@openlayer/schemas/effect/project-workspace'
import { Context, type Effect } from 'effect'

import type { DaemonTaskWorkspaceContextError } from '../daemon-api/daemon-api.errors'

export interface TaskWorkspaceContextInput {
	readonly taskId: string
}

/**
 * Launch reads fail on transport errors; only background tracking may degrade, so an agent never
 * starts with silently missing sibling repositories.
 */
export interface TaskWorkspaceContextService {
	readonly loadTaskWorkspaceContext: (
		input: TaskWorkspaceContextInput,
	) => Effect.Effect<TaskWorkspaceContextRecord | null, DaemonTaskWorkspaceContextError>
	/** A reconcile loop over many sessions makes at most one API call per task per freshness window. */
	readonly recentTaskWorkspaceContext: (
		input: TaskWorkspaceContextInput,
	) => Effect.Effect<TaskWorkspaceContextRecord | null>
}

export class TaskWorkspaceContext extends Context.Service<TaskWorkspaceContext, TaskWorkspaceContextService>()(
	'TaskWorkspaceContext',
) {}
