import { useCallback, useRef } from 'react'

const AT_BOTTOM_THRESHOLD_PX = 80

export function useMobileStickToBottom(): {
	scrollRef: (el: HTMLElement | null) => void
	contentRef: (el: HTMLElement | null) => void
} {
	const scrollElRef = useRef<HTMLElement | null>(null)
	const isAtBottomRef = useRef(true)
	const rafRef = useRef<number | null>(null)
	const observerRef = useRef<ResizeObserver | null>(null)

	const scrollToBottom = useCallback(() => {
		const el = scrollElRef.current
		if (!el) return
		el.scrollTop = el.scrollHeight
		isAtBottomRef.current = true
	}, [])

	const handleScroll = useCallback(() => {
		const el = scrollElRef.current
		if (!el) return
		isAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_THRESHOLD_PX
	}, [])

	const scrollRef = useCallback(
		(el: HTMLElement | null) => {
			const prev = scrollElRef.current
			if (prev) prev.removeEventListener('scroll', handleScroll)
			scrollElRef.current = el
			if (el) el.addEventListener('scroll', handleScroll, { passive: true })
		},
		[handleScroll],
	)

	const contentRef = useCallback(
		(el: HTMLElement | null) => {
			if (observerRef.current) {
				observerRef.current.disconnect()
				observerRef.current = null
			}
			if (rafRef.current !== null) {
				cancelAnimationFrame(rafRef.current)
				rafRef.current = null
			}
			if (!el || typeof ResizeObserver === 'undefined') return

			// The observer fires once on `observe()`, which pins to the bottom on
			// first layout, then again on every content-size change (new rows /
			// streaming text growing the list).
			const observer = new ResizeObserver(() => {
				if (!isAtBottomRef.current || rafRef.current !== null) return
				rafRef.current = requestAnimationFrame(() => {
					rafRef.current = null
					scrollToBottom()
				})
			})
			observer.observe(el)
			observerRef.current = observer
		},
		[scrollToBottom],
	)

	return { scrollRef, contentRef }
}
