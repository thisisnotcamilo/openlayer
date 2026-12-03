import { SessionLabelBadge } from '@openlayer/ui/components/session-label-badge'
import type { FC } from 'react'

import { useTaskMostProgressedLabel } from '@/hooks/live-queries/useTaskMostProgressedLabel'

export interface TaskLabelCellProps {
	taskId: string
}

export const TaskLabelCell: FC<TaskLabelCellProps> = ({ taskId }) => {
	const { label } = useTaskMostProgressedLabel(taskId)

	if (!label) {
		return null
	}

	return <SessionLabelBadge label={label} />
}
