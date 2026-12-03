import { type MutableRefObject, useRef } from 'react'

import { useMountEffect } from '@/hooks/useMountEffect'

/** Returns a ref so consumers read the latest value without forcing re-renders. */
export function useIsAtBottom(
	parentRef: MutableRefObject<HTMLElement | null>,
	threshold = 60,
): { isAtBottomRef: MutableRefObject<boolean> } {
	const isAtBottomRef = useRef(true)

	useMountEffect(() => {
		const el = parentRef.current
		if (!el) return

		const update = () => {
			isAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < threshold
		}

		const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
		resizeObserver?.observe(el)
		el.addEventListener('scroll', update, { passive: true })
		return () => {
			resizeObserver?.disconnect()
			el.removeEventListener('scroll', update)
		}
	})

	return { isAtBottomRef }
}
