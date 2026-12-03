export type TaskViewMode = 'everything' | 'mine'

export interface TaskScope {
	mode: TaskViewMode
	selectedUserIds: string[]
	currentUserId: string | null
}

interface EligibilityTask {
	archived: boolean
	is_draft?: boolean | null
	resource_owner_user_id: string | null
}

interface ScopeTask {
	resource_owner_user_id: string | null
}

/**
 * Active non-draft, or an active draft owned by the current user.
 *
 * Drafts are private: a teammate's draft is never eligible, in any mode, even
 * when that teammate is explicitly selected in the Everything picker.
 */
export function isTaskEligible(task: EligibilityTask, scope: TaskScope): boolean {
	if (task.archived) return false
	if (!task.is_draft) return true
	return scope.currentUserId !== null && task.resource_owner_user_id === scope.currentUserId
}

export function isTaskEligibleForBoard(task: EligibilityTask, scope: TaskScope): boolean {
	return !task.is_draft && isTaskEligible(task, scope)
}

export function matchesTaskScope(
	task: ScopeTask,
	sessionCreatorIds: Iterable<string | null>,
	scope: TaskScope,
): boolean {
	if (scope.mode === 'mine') {
		const userId = scope.currentUserId
		if (!userId) return false
		if (task.resource_owner_user_id === userId) return true
		for (const creatorId of sessionCreatorIds) {
			if (creatorId === userId) return true
		}
		return false
	}

	if (scope.selectedUserIds.length === 0) return true
	return task.resource_owner_user_id !== null && scope.selectedUserIds.includes(task.resource_owner_user_id)
}
