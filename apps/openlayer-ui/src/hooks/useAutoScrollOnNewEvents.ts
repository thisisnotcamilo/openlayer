import { type MutableRefObject, useEffect, useRef } from 'react'

import { recordSendScrollDiagnostic } from '@/lib/send-scroll-diagnostics'

/**
 * `itemCount` should reflect the virtualizer's visible item count (root events + expanded
 * sub-agent rows), not just `rootEvents.length`. Sub-agent events streamed under an expanded
 * agent group grow `virtualItems.length` without changing `rootEvents.length`, so watching only
 * root events lets content extend below the viewport.
 */
export function useAutoScrollOnNewEvents({
	itemCount,
	isAtBottomRef,
	jumpToBottom,
	growthBaselineKey,
}: {
	itemCount: number
	isAtBottomRef: MutableRefObject<boolean>
	jumpToBottom: () => void
	/**
	 * Changing this key resets the count baseline without scrolling, so growth from
	 * expanding a group near the tail does not yank the viewport to the bottom.
	 */
	growthBaselineKey?: unknown
}): void {
	const prevLengthRef = useRef(itemCount)
	const prevKeyRef = useRef(growthBaselineKey)

	useEffect(() => {
		const prev = prevLengthRef.current
		prevLengthRef.current = itemCount
		const baselineReset = prevKeyRef.current !== growthBaselineKey
		prevKeyRef.current = growthBaselineKey
		if (itemCount !== prev) {
			recordSendScrollDiagnostic('visible_item_count_changed', {
				previousItemCount: prev,
				itemCount,
				isAtBottom: isAtBottomRef.current,
				willJumpToBottom: !baselineReset && itemCount > prev && isAtBottomRef.current,
			})
		}
		if (!baselineReset && itemCount > prev && isAtBottomRef.current) {
			jumpToBottom()
		}
	}, [itemCount, growthBaselineKey, isAtBottomRef, jumpToBottom])
}
