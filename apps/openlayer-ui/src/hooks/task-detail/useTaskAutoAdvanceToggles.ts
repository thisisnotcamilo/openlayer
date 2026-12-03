import { useMemo } from 'react'
import { toast } from 'sonner'

import type { TaskDetailTask } from '@/hooks/task-detail/useTaskDetailData'
import type { useTaskSettings } from '@/hooks/useTaskSettings'
import { logger } from '@/lib/logger'

type UpdateAutoAdvance = ReturnType<typeof useTaskSettings>['updateAutoAdvance']

export function useTaskAutoAdvanceToggles({
	task,
	updateAutoAdvance,
}: {
	task: TaskDetailTask | undefined
	updateAutoAdvance: UpdateAutoAdvance
}) {
	type AutoAdvanceField = keyof Omit<Parameters<UpdateAutoAdvance>[0], 'taskId'>
	return useMemo(() => {
		const makeToggle = (field: AutoAdvanceField) => (checked: boolean) => {
			if (!task) return
			const transaction = updateAutoAdvance({
				taskId: task.id,
				[field]: checked,
			} as Parameters<UpdateAutoAdvance>[0])
			transaction.isPersisted.promise.catch((error) => {
				toast.error('Could not update auto-advance setting. The change was undone.')
				logger.error(error, { action: 'updateAutoAdvance', taskId: task.id })
			})
		}

		return {
			handleAutoAdvanceToggle: makeToggle('autoAdvanceQuestionsToResearch'),
			handleResearchToDesignToggle: makeToggle('autoAdvanceResearchToDesign'),
			handlePlanToWorktreeToggle: makeToggle('autoAdvanceAfterPlan'),
			handleWorktreeToImplementationToggle: makeToggle('autoAdvanceWorktreeToImplementation'),
			handleImplementationToPrToggle: makeToggle('autoAdvanceImplementationToPr'),
		}
	}, [task, updateAutoAdvance])
}
