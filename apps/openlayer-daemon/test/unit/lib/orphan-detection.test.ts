import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { ORPHAN_CHECK_INTERVAL_MS, parentPidFrom, startOrphanDetection } from '../../../src/lib/orphan-detection'

const originalPpidDescriptor = Object.getOwnPropertyDescriptor(process, 'ppid')
const originalSetInterval = globalThis.setInterval
const originalClearInterval = globalThis.clearInterval
let intervalCallback: (() => void) | undefined
let intervalMs: number | undefined
let currentPpid = 123

function tickInterval() {
	intervalCallback?.()
}

describe('parentPidFrom', () => {
	test('a daemon started without a declared parent is not watched', () => {
		expect(parentPidFrom(undefined)).toBeNull()
	})

	test('the declared parent is the pid to watch', () => {
		expect(parentPidFrom('4242')).toBe(4242)
	})

	test.each(['', '1', '0', '-5', 'abc', '12.5'])('refuses the declared parent %j', (declared) => {
		expect(() => parentPidFrom(declared)).toThrow('OPENLAYER_DAEMON_PARENT_PID')
	})
})

describe('startOrphanDetection', () => {
	beforeEach(() => {
		intervalCallback = undefined
		intervalMs = undefined
		globalThis.setInterval = vi.fn((callback: () => void, ms?: number) => {
			intervalCallback = callback
			intervalMs = ms
			return 1 as unknown as ReturnType<typeof setInterval>
		}) as unknown as typeof setInterval
		globalThis.clearInterval = vi.fn(() => {}) as unknown as typeof clearInterval
		currentPpid = 123
		Object.defineProperty(process, 'ppid', { configurable: true, get: () => currentPpid })
	})

	afterEach(() => {
		globalThis.setInterval = originalSetInterval
		globalThis.clearInterval = originalClearInterval
		if (originalPpidDescriptor) {
			Object.defineProperty(process, 'ppid', originalPpidDescriptor)
		}
	})

	test('does not watch a daemon without a declared parent, even one parented by launchd', () => {
		currentPpid = 1
		const onOrphaned = vi.fn()

		startOrphanDetection(onOrphaned, null)()

		expect(setInterval).not.toHaveBeenCalled()
		expect(onOrphaned).not.toHaveBeenCalled()
	})

	test('keeps running while the declared parent is alive, and stops on request', () => {
		const onOrphaned = vi.fn()
		const stop = startOrphanDetection(onOrphaned, 123)

		expect(intervalMs).toBe(ORPHAN_CHECK_INTERVAL_MS)
		tickInterval()
		stop()

		expect(onOrphaned).not.toHaveBeenCalled()
		expect(clearInterval).toHaveBeenCalledTimes(1)
	})

	test('calls onOrphaned once when the declared parent dies', () => {
		const onOrphaned = vi.fn()
		const stop = startOrphanDetection(onOrphaned, 123)

		currentPpid = 1
		tickInterval()
		tickInterval()
		stop()

		expect(onOrphaned).toHaveBeenCalledTimes(1)
	})

	test('calls onOrphaned at once when the declared parent died before detection started', () => {
		// Given an app (pid 123) killed before its daemon started, so launchd adopted the daemon
		currentPpid = 1
		const onOrphaned = vi.fn()

		// When detection starts
		startOrphanDetection(onOrphaned, 123)

		// Then the daemon is orphaned without waiting for a check
		expect(onOrphaned).toHaveBeenCalledTimes(1)
		expect(setInterval).not.toHaveBeenCalled()
	})

	test('calls onOrphaned at once when a process other than launchd adopted the daemon', () => {
		currentPpid = 777
		const onOrphaned = vi.fn()

		startOrphanDetection(onOrphaned, 123)

		expect(onOrphaned).toHaveBeenCalledTimes(1)
	})
})
