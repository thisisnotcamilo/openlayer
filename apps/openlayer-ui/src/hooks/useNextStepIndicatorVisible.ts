import type { Virtualizer } from '@tanstack/react-virtual'
import type { MutableRefObject } from 'react'

import { useEventInViewport } from './useEventInViewport'

export interface UseNextStepIndicatorVisibleArgs {
	nextStepEventIds: string[]
	dismissedEventId: string | null
	isReadyForInput: boolean
	virtualizerRef: MutableRefObject<Virtualizer<HTMLDivElement, Element> | null>
	parentRef: MutableRefObject<HTMLDivElement | null>
}

export interface UseNextStepIndicatorVisibleResult {
	visible: boolean
	lastNextStepId: string | null
}

export function useNextStepIndicatorVisible({
	nextStepEventIds,
	dismissedEventId,
	isReadyForInput,
	virtualizerRef,
	parentRef,
}: UseNextStepIndicatorVisibleArgs): UseNextStepIndicatorVisibleResult {
	const lastNextStepId = nextStepEventIds[nextStepEventIds.length - 1] ?? null
	const inViewport = useEventInViewport(virtualizerRef, parentRef, lastNextStepId)
	const isDismissed = !!lastNextStepId && dismissedEventId === lastNextStepId
	const visible = !!lastNextStepId && isReadyForInput && !isDismissed && !inViewport

	return { visible, lastNextStepId }
}
