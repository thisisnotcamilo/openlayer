import { useCallback, useRef } from 'react'

/**
 * Held in a ref, not state: callers only read it inside event handlers via
 * shouldIgnoreMouseEvent, and startKeyboardNavigation fires on every j/k. As
 * state it would re-render the session detail provider (and everything under
 * it) twice per keypress.
 */
export function useSuppressHoverDuringKeyboardScroll(delay: number = 300) {
	const isKeyboardNavigatingRef = useRef(false)
	const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

	const startKeyboardNavigation = useCallback(() => {
		isKeyboardNavigatingRef.current = true

		if (timeoutRef.current) {
			clearTimeout(timeoutRef.current)
		}

		timeoutRef.current = setTimeout(() => {
			isKeyboardNavigatingRef.current = false
		}, delay)
	}, [delay])

	const shouldIgnoreMouseEvent = useCallback((): boolean => isKeyboardNavigatingRef.current, [])

	return {
		startKeyboardNavigation,
		shouldIgnoreMouseEvent,
	}
}
