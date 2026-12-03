import { afterEach, describe, expect, it, vi } from 'vitest'

import { calculateWeekRange, formatDate, getUtcIsoWeekMonday } from '../../src/orpc/api/metrics/utils'

describe('calculateWeekRange', () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	it('includes the current week of a caller ahead of UTC on a UTC Sunday night', () => {
		// Given UTC is Sunday 2026-11-22 23:30, which is already Monday 2026-11-23 for a UTC+10 caller
		vi.useFakeTimers({ now: new Date('2026-11-22T23:30:00Z') })

		// When the weekly range is resolved
		const { endDate, endTimestamp } = calculateWeekRange(4)

		// Then the last week bucket is the caller's current week and the window reaches past now
		expect(formatDate(getUtcIsoWeekMonday(endDate), 0)).toBe('2026-11-23')
		expect(endTimestamp).toBeGreaterThan(BigInt(Date.now()))
	})

	it('ends on the next UTC midnight just after a UTC Monday begins', () => {
		// Given UTC is Monday 2026-11-23 00:00:01
		vi.useFakeTimers({ now: new Date('2026-11-23T00:00:01Z') })

		// When the weekly range is resolved
		const { startDate, endDate } = calculateWeekRange(4)

		// Then the window ends at Tuesday 00:00 UTC, stays in the current week, and starts four weeks back
		expect(endDate.toISOString()).toBe('2026-11-24T00:00:00.000Z')
		expect(formatDate(getUtcIsoWeekMonday(endDate), 0)).toBe('2026-11-23')
		expect(formatDate(getUtcIsoWeekMonday(startDate), 0)).toBe('2026-10-26')
	})
})
