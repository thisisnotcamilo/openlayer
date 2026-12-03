import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'

import { useSingleFlight } from './useSingleFlight'

test('Given a running task, when run is called again before it settles, then the task runs once', async () => {
	let calls = 0
	let settle = () => {}
	const task = () => {
		calls += 1
		return new Promise<void>((resolve) => {
			settle = resolve
		})
	}
	const { result } = renderHook(() => useSingleFlight(task))

	let first: Promise<void> = Promise.resolve()
	act(() => {
		first = result.current.run()
		void result.current.run()
	})

	expect(calls).toBe(1)
	expect(result.current.isInFlight).toBe(true)
	expect(result.current.isInFlightNow()).toBe(true)

	await act(async () => {
		settle()
		await first
	})

	expect(result.current.isInFlight).toBe(false)
})

test('Given a task that fails, when it settles, then the next run starts again', async () => {
	let calls = 0
	const task = async () => {
		calls += 1
		throw new Error('failed')
	}
	const { result } = renderHook(() => useSingleFlight(task))

	await act(() => result.current.run().catch(() => {}))
	await act(() => result.current.run().catch(() => {}))

	expect(calls).toBe(2)
	expect(result.current.isInFlightNow()).toBe(false)
})
