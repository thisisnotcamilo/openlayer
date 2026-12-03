import { useCallback, useRef, useState } from 'react'

/**
 * Runs an async task at most once at a time. The ref guard also drops repeated events
 * that arrive before React renders the in-flight state.
 */
export function useSingleFlight(task: () => Promise<void>) {
	const inFlightRef = useRef(false)
	const [isInFlight, setIsInFlight] = useState(false)

	const run = useCallback(async () => {
		if (inFlightRef.current) return
		inFlightRef.current = true
		setIsInFlight(true)
		try {
			await task()
		} finally {
			inFlightRef.current = false
			setIsInFlight(false)
		}
	}, [task])

	const isInFlightNow = useCallback(() => inFlightRef.current, [])

	return { run, isInFlight, isInFlightNow }
}
