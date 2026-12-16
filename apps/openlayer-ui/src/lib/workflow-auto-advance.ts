import type { TaskWorkflowType, WorktreeTiming } from '@openlayer/schemas/effect/taskconfiguration'

export type AutoAdvanceToggleId =
	| 'auto_advance_after_plan'
	| 'auto_advance_worktree_to_implementation'
	| 'auto_advance_implementation_to_pr'

export function getVisibleAutoAdvanceToggles(
	workflowType: TaskWorkflowType | null,
	worktreeTiming: WorktreeTiming | null,
): Set<AutoAdvanceToggleId> {
	const visible = new Set<AutoAdvanceToggleId>()
	const effectiveWorktreeTiming = worktreeTiming ?? 'later'

	if (workflowType) {
		visible.add('auto_advance_implementation_to_pr')
	}

	if (!workflowType || workflowType === 'oneshot') {
		return visible
	}

	if (workflowType === 'rpi') {
		// The backend resolves the next step from worktree_timing: Worktree for later, Implementation otherwise.
		visible.add('auto_advance_after_plan')
	}

	if (effectiveWorktreeTiming !== 'later') {
		return visible
	}

	visible.add('auto_advance_worktree_to_implementation')

	return visible
}

export function getPlanAutoAdvanceCopy(worktreeTiming: WorktreeTiming | null): { label: string; title: string } {
	// The persisted setting is still named plan-to-worktree, but the UI presents
	// the product behavior: auto-advance after plan to whichever next phase the task timing selects.
	return worktreeTiming === 'now' || worktreeTiming === 'never'
		? { label: 'Plan → Implementation', title: 'Automatically launch implementation when plan session completes' }
		: { label: 'Plan → Worktree', title: 'Automatically set up worktree when plan session completes' }
}
