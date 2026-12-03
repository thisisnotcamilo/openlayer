import type { RefObject } from 'react'

import { useFocusStore } from '@/hooks/stores/focusStore'
import { useMountEffect } from '@/hooks/useMountEffect'

type FocusState = ReturnType<typeof useFocusStore.getState>

/**
 * Scrolls the element that a focus-store cursor points at into view whenever the cursor moves.
 * Subscribes imperatively so cursor movement never re-renders the list owner. The selector is
 * read once at mount: callers pass configuration that is fixed for the life of the list.
 */
export function useFocusCursorScroll(
	containerRef: RefObject<HTMLElement | null>,
	selectFocusedElement: (state: FocusState) => string | null,
	behavior: ScrollBehavior,
) {
	useMountEffect(() =>
		useFocusStore.subscribe((state, previousState) => {
			const selector = selectFocusedElement(state)
			if (!selector || selector === selectFocusedElement(previousState)) return
			containerRef.current?.querySelector(selector)?.scrollIntoView({ behavior, block: 'nearest' })
		}),
	)
}
