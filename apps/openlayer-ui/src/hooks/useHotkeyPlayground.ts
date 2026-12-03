import {
	initialPlaygroundState,
	type PlaygroundState,
	playgroundActionForKeyEvent,
	playgroundConsumesEscape,
	playgroundReducer,
} from '@openlayer/ui/components/hotkey-playground'
import { useCallback, useLayoutEffect, useReducer, useRef } from 'react'

import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { useAppHotkeys } from '@/hooks/hotkeys/useAppHotkeys'
import { useMountEffect } from '@/hooks/useMountEffect'

const PLAYGROUND_KEYS = 'j,k,h,l,s,r,enter,down,up,left,right,shift+h,shift+l,shift+s,shift+left,shift+right'

/**
 * Radix's DismissableLayer listens for Escape on `document` in the capture
 * phase and closes the dialog unless `event.defaultPrevented`, and its
 * `onEscapeKeyDown` prop proved unreliable. A capture-phase listener on
 * `window` fires first because `window` is an ancestor of `document`. While
 * the fake session input is focused it calls `stopImmediatePropagation()`, so
 * Escape only blurs the input instead of closing the guide.
 */
export function useHotkeyPlayground({ open = false, enabled = true }: { open?: boolean; enabled?: boolean } = {}): {
	state: PlaygroundState
	reset: () => void
} {
	const [state, dispatch] = useReducer(playgroundReducer, initialPlaygroundState)
	const latestRef = useRef({ open, enabled, state })

	useLayoutEffect(() => {
		latestRef.current = { open, enabled, state }
	}, [open, enabled, state])

	useAppHotkeys(
		PLAYGROUND_KEYS,
		(event) => {
			const action = playgroundActionForKeyEvent(event)
			if (!action) return
			event.preventDefault()
			dispatch(action)
		},
		{ scopes: [HOTKEY_SCOPES.HOTKEY_HELP], enableOnFormTags: false, enabled },
	)

	useMountEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return
			const { open: latestOpen, enabled: latestEnabled, state: latestState } = latestRef.current
			if (!latestOpen || !latestEnabled) return
			if (!playgroundConsumesEscape(latestState)) return
			// Beat Radix's document-level capture handler entirely.
			event.preventDefault()
			event.stopImmediatePropagation()
			dispatch({ type: 'escape' })
		}

		window.addEventListener('keydown', onKeyDown, { capture: true })
		return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
	})

	const reset = useCallback(() => {
		dispatch({ type: 'reset' })
	}, [])

	return { state, reset }
}
