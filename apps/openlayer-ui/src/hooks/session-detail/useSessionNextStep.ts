import type { NextStepSuggestion } from '@openlayer/db/zodschemas/next-step'
import type { ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import { SKILL_ID_TO_SLASH_COMMAND } from '@openlayer/ui/constants/rpi-skills'
import { useNavigate } from '@tanstack/react-router'
import type { Virtualizer } from '@tanstack/react-virtual'
import { type MutableRefObject, useCallback, useMemo } from 'react'

import type { VirtualStreamItem } from '@/components/conversation-stream/WiredConversationStream'
import { useExistingSessionForNextStep } from '@/hooks/live-queries/useExistingSessionForNextStep'
import { useDismissedNextStepStore } from '@/hooks/stores/dismissedNextStepStore'
import { useFocusStore } from '@/hooks/stores/focusStore'
import { useEventInViewport } from '@/hooks/useEventInViewport'
import { useNextStepIndicatorVisible } from '@/hooks/useNextStepIndicatorVisible'
import { useSmartSessionEntryScroll } from '@/hooks/useSmartSessionEntryScroll'

import type { SessionDetailSession } from './useSessionDetailData'

type DraftSearch = (typeof import('@/routes/_app/sessions/draft').Route)['types']['fullSearchSchema']

export function useSessionNextStep({
	sessionId,
	session,
	events,
	hasEvents,
	isSessionReady,
	isSessionLoading,
	approvalsReady,
	nextStepEventIds,
	pendingApprovalEventIds,
	autoAdvanceConfig,
	isAutoAdvanceEnabled,
	virtualizerRef,
	virtualItemsRef,
	scrollContainerRef,
	jumpToBottom,
}: {
	sessionId: string
	session: SessionDetailSession | undefined
	events: ConversationEvent[]
	hasEvents: boolean
	isSessionReady: boolean
	isSessionLoading: boolean
	approvalsReady: boolean
	nextStepEventIds: string[]
	pendingApprovalEventIds: string[]
	autoAdvanceConfig: { targetLabel: string | null }
	isAutoAdvanceEnabled: boolean
	virtualizerRef: MutableRefObject<Virtualizer<HTMLDivElement, Element> | null>
	virtualItemsRef: MutableRefObject<VirtualStreamItem[] | null>
	scrollContainerRef: MutableRefObject<HTMLDivElement | null>
	jumpToBottom: () => void
}) {
	const navigate = useNavigate()

	const lastNextStepEventId = nextStepEventIds[nextStepEventIds.length - 1] ?? null

	const dismissedNextStepEventId = useDismissedNextStepStore((s) =>
		lastNextStepEventId && s.dismissedEventIds.has(lastNextStepEventId) ? lastNextStepEventId : null,
	)

	const dismissNextStep = useCallback(() => {
		if (lastNextStepEventId) {
			useDismissedNextStepStore.getState().dismiss(lastNextStepEventId)
		}
	}, [lastNextStepEventId])

	const lastNextStepSuggestion = useMemo(() => {
		if (!lastNextStepEventId) return null
		const ev = events.find((e) => e.id === lastNextStepEventId)
		return ev?.nextStepSuggestion ?? null
	}, [events, lastNextStepEventId])

	// Uses the triple-rAF settle pattern to handle dynamic row measurement.
	const scrollToNextStepEvent = useCallback(
		(eventId: string) => {
			const v = virtualizerRef.current
			const items = virtualItemsRef.current
			if (!v || !items) return
			const idx = items.findIndex((it) => (it.type === 'event' || it.type === 'root') && it.event.id === eventId)
			if (idx < 0) return
			v.scrollToIndex(idx, { align: 'end' })
			useFocusStore.getState().setFocusedEventId(eventId, 'keyboard')
			requestAnimationFrame(() => {
				v.scrollToIndex(idx, { align: 'end' })
				requestAnimationFrame(() => v.scrollToIndex(idx, { align: 'end' }))
			})
		},
		[virtualizerRef, virtualItemsRef],
	)

	const lastNextStepEventInViewport = useEventInViewport(virtualizerRef, scrollContainerRef, lastNextStepEventId)

	const handleScrollToNextStep = useCallback(() => {
		if (!lastNextStepEventId) return
		scrollToNextStepEvent(lastNextStepEventId)
		useDismissedNextStepStore.getState().dismiss(lastNextStepEventId)
	}, [lastNextStepEventId, scrollToNextStepEvent])

	// Events are sorted ascending by created_at.
	const oldestPendingApprovalEventId = pendingApprovalEventIds[0] ?? null

	const oldestPendingApprovalInViewport = useEventInViewport(
		virtualizerRef,
		scrollContainerRef,
		oldestPendingApprovalEventId,
	)

	const scrollToPendingApprovalEvent = useCallback(
		(eventId: string) => {
			const v = virtualizerRef.current
			const items = virtualItemsRef.current
			if (!v || !items) return
			const idx = items.findIndex((it) => (it.type === 'event' || it.type === 'root') && it.event.id === eventId)
			if (idx < 0) return
			v.scrollToIndex(idx, { align: 'end' })
			useFocusStore.getState().setFocusedEventId(eventId, 'keyboard')
			requestAnimationFrame(() => {
				v.scrollToIndex(idx, { align: 'end' })
				requestAnimationFrame(() => v.scrollToIndex(idx, { align: 'end' }))
			})
		},
		[virtualizerRef, virtualItemsRef],
	)

	useSmartSessionEntryScroll({
		sessionId,
		hasEvents,
		isSessionReady,
		isSessionLoading,
		approvalsReady,
		oldestPendingApprovalEventId,
		events,
		scrollToPendingApprovalEvent,
		jumpToBottom,
	})

	const handleScrollToPendingApproval = useCallback(() => {
		if (!oldestPendingApprovalEventId) return
		scrollToPendingApprovalEvent(oldestPendingApprovalEventId)
	}, [oldestPendingApprovalEventId, scrollToPendingApprovalEvent])

	const handleRowProceedToNextStep = useCallback(
		(_eventId: string, suggestion: NextStepSuggestion) => {
			if (suggestion.extraction.type !== 'next_step_found') return

			const { nextStepType, suggestedDirectory } = suggestion.extraction

			const slashCommand = SKILL_ID_TO_SLASH_COMMAND[nextStepType]
			const workingDir = suggestedDirectory || session?.working_directory
			const search: DraftSearch = { slashCommand, updateTaskDir: true }
			if (session?.task_id) search.taskId = session.task_id
			if (workingDir) search.workingDirectory = workingDir
			if (session?.permissions_mode) search.permissionsMode = session.permissions_mode

			dismissNextStep()
			navigate({
				to: '/sessions/draft',
				search,
			})
		},
		[session, navigate, dismissNextStep],
	)

	// Only consider siblings created AFTER the current session to handle rewind/redo scenarios
	const { siblingSessionId } = useExistingSessionForNextStep(
		session?.task_id,
		autoAdvanceConfig.targetLabel,
		session?.created_at,
		session?.id,
	)

	const handleNavigateToSibling = useCallback(() => {
		if (!siblingSessionId) return
		navigate({ to: '/sessions/$sessionId', params: { sessionId: siblingSessionId } })
	}, [siblingSessionId, navigate])

	const isRunning = session?.status === 'running' || session?.status === 'launching'

	// Bottom clearance keeps the floating next-step bar off the last message.
	const { visible: nextStepIndicatorVisible } = useNextStepIndicatorVisible({
		nextStepEventIds,
		dismissedEventId: dismissedNextStepEventId,
		isReadyForInput: session?.status === 'ready_for_input',
		virtualizerRef,
		parentRef: scrollContainerRef,
	})

	const nextStepVisible =
		nextStepIndicatorVisible &&
		!isRunning &&
		(!isAutoAdvanceEnabled || (isAutoAdvanceEnabled && !siblingSessionId && session?.status === 'ready_for_input'))

	return {
		lastNextStepEventId,
		dismissedNextStepEventId,
		lastNextStepSuggestion,
		lastNextStepEventInViewport,
		scrollToNextStepEvent,
		handleScrollToNextStep,
		oldestPendingApprovalEventId,
		oldestPendingApprovalInViewport,
		scrollToPendingApprovalEvent,
		handleScrollToPendingApproval,
		handleRowProceedToNextStep,
		siblingSessionId,
		handleNavigateToSibling,
		nextStepVisible,
	}
}
