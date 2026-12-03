import type { SessionLabel } from '@openlayer/ui/components/session-label-badge'
import { RPI_LABELS } from '@openlayer/ui/constants/rpi-skills'
import { and, eq, not, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'

export interface TaskMostProgressedLabelResult {
	label: SessionLabel | null
	isReady: boolean
}

function getLabelProgressIndex(label: SessionLabel): number {
	return RPI_LABELS.findIndex((l) => l.name === label.name)
}

export function useTaskMostProgressedLabel(taskId: string | undefined): TaskMostProgressedLabelResult {
	const { sessionsCollection } = useSync()

	const { data: sessions, isReady } = useLiveQuery(
		(q) => {
			if (!taskId) return undefined
			return q
				.from({ sessions: sessionsCollection })
				.select(({ sessions }) => ({
					labels: sessions.labels,
				}))
				.where(({ sessions }) => and(eq(sessions.task_id, taskId), not(eq(sessions.archived, true))))
		},
		[sessionsCollection, taskId],
	)

	const label = useMemo(() => {
		if (!sessions || sessions.length === 0) return null

		let mostProgressed: SessionLabel | null = null
		let highestIndex = -1

		for (const session of sessions) {
			for (const lbl of session.labels ?? []) {
				const index = getLabelProgressIndex(lbl)
				if (index > highestIndex) {
					highestIndex = index
					mostProgressed = lbl
				}
			}
		}

		return mostProgressed
	}, [sessions])

	return { label, isReady }
}
