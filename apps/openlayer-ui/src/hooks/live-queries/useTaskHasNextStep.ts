import { NextStepSuggestionSchema } from '@openlayer/db/zodschemas/next-step'
import { and, eq, not, useLiveQuery } from '@tanstack/react-db'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'

interface NextStepData {
	nextStepPrompt: string
	nextStepSummary: string
	nextStepType: string
	taskReference: string
	suggestedDirectory?: string
	workingDirectory?: string | null
	permissionsMode?: string | null
	taskId?: string | null
}

export interface TaskHasNextStepResult {
	hasNextStep: boolean
	sessionId: string | null
	sessionCreatedAt: bigint | null
	nextStepData: NextStepData | null
	isReady: boolean
}

type TaskSessionCandidate = {
	id: string
	created_at: bigint
	next_step_suggestions: readonly unknown[] | null
	working_directory: string | null
	permissions_mode: string | null
	task_id: string | null
	last_activity_at: bigint | null
}

export function useTaskHasNextStep(taskId: string | undefined): TaskHasNextStepResult {
	const { sessionsCollection } = useSync()

	const { data: sessionData, isReady } = useLiveQuery(
		(q) => {
			if (!taskId) return undefined
			return q
				.from({ sessions: sessionsCollection })
				.select(({ sessions }) => ({
					id: sessions.id,
					created_at: sessions.created_at,
					next_step_suggestions: sessions.next_step_suggestions,
					working_directory: sessions.working_directory,
					permissions_mode: sessions.permissions_mode,
					task_id: sessions.task_id,
					last_activity_at: sessions.last_activity_at,
				}))
				.where(({ sessions }) => and(eq(sessions.task_id, taskId), not(eq(sessions.archived, true))))
		},
		[sessionsCollection, taskId],
	)

	const result = useMemo(() => {
		const mostRecentSession = (sessionData ?? []).reduce<TaskSessionCandidate | null>((mostRecent, session) => {
			if (!mostRecent) return session

			const mostRecentLastActivityAt =
				mostRecent.last_activity_at == null ? Number.NEGATIVE_INFINITY : Number(mostRecent.last_activity_at)
			const sessionLastActivityAt =
				session.last_activity_at == null ? Number.NEGATIVE_INFINITY : Number(session.last_activity_at)

			return sessionLastActivityAt > mostRecentLastActivityAt ? session : mostRecent
		}, null)

		if (!mostRecentSession) {
			return { hasNextStep: false, sessionId: null, sessionCreatedAt: null, nextStepData: null }
		}

		const firstSuggestion = mostRecentSession.next_step_suggestions?.[0]
		if (!firstSuggestion) {
			return { hasNextStep: false, sessionId: null, sessionCreatedAt: null, nextStepData: null }
		}

		const parsedSuggestion = NextStepSuggestionSchema.safeParse(firstSuggestion)

		if (!parsedSuggestion.success || parsedSuggestion.data.extraction.type !== 'next_step_found') {
			return { hasNextStep: false, sessionId: null, sessionCreatedAt: null, nextStepData: null }
		}

		const extraction = parsedSuggestion.data.extraction

		return {
			hasNextStep: true,
			sessionId: mostRecentSession.id,
			sessionCreatedAt: mostRecentSession.created_at,
			nextStepData: {
				nextStepPrompt: extraction.nextStepPrompt,
				nextStepSummary: extraction.nextStepSummary,
				nextStepType: extraction.nextStepType,
				taskReference: extraction.taskReference,
				suggestedDirectory: extraction.suggestedDirectory,
				workingDirectory: mostRecentSession.working_directory,
				permissionsMode: mostRecentSession.permissions_mode,
				taskId: mostRecentSession.task_id,
			},
		}
	}, [sessionData])

	return {
		...result,
		isReady,
	}
}
