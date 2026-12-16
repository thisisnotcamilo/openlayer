import type { Task } from '@openlayer/db/tables/tasks'
import { useMemo } from 'react'

import { getPlanAutoAdvanceCopy, getVisibleAutoAdvanceToggles } from '@/lib/workflow-auto-advance'
import { getWorkflowPhases } from '@/lib/workflow-phases'

export function useTaskWorkflowInfo(task: Pick<Task, 'workflow_type' | 'worktree_timing'> | undefined) {
	const workflowType = task?.workflow_type ?? null
	const worktreeTiming = task?.worktree_timing ?? null

	const workflowPhases = useMemo(
		() => getWorkflowPhases(workflowType, worktreeTiming),
		[workflowType, worktreeTiming],
	)
	const visibleAutoAdvanceToggles = useMemo(
		() => getVisibleAutoAdvanceToggles(workflowType, worktreeTiming),
		[workflowType, worktreeTiming],
	)

	const { label: planAutoAdvanceLabel, title: planAutoAdvanceTitle } = getPlanAutoAdvanceCopy(worktreeTiming)

	return { workflowPhases, visibleAutoAdvanceToggles, planAutoAdvanceLabel, planAutoAdvanceTitle }
}
