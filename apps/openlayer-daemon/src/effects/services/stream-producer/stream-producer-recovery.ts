import { DurableStreamError, FetchError } from '@durable-streams/client'

export const isNotFoundCause = (cause: unknown) =>
	(cause instanceof FetchError && cause.status === 404) ||
	(cause instanceof DurableStreamError && (cause.status === 404 || cause.code === 'NOT_FOUND'))

// A Durable Streams 404 means the stream does not exist server-side (never hydrated, or expired).
// The producer drops the failed batch and re-POSTs the next one every ~lingerMs, so an unguarded
// persistent 404 becomes a hot loop that starves the daemon event loop.
export const NOT_FOUND_LOG_THROTTLE_MS = 5_000
const NOT_FOUND_HEAL_AFTER_STREAK = 3
const NOT_FOUND_MAX_HEAL_ATTEMPTS = 5
const NOT_FOUND_HEAL_BASE_DELAY_MS = 500
const NOT_FOUND_HEAL_MAX_DELAY_MS = 10_000
export const NOT_FOUND_SUPERVISOR_TICK_MS = 1_000

export const notFoundHealDelayMs = (attempt: number): number => {
	const capped = Math.min(NOT_FOUND_HEAL_MAX_DELAY_MS, NOT_FOUND_HEAL_BASE_DELAY_MS * 2 ** (attempt - 1))
	return Math.floor(capped / 2 + (Math.random() * capped) / 2)
}

export type NotFoundHealAction = 'reset' | 'wait' | 'heal' | 'halt'

export interface NotFoundHealState {
	notFoundStreak: number
	healAttempts: number
	healInFlight: boolean
	offsetAdvanced: boolean
	now: number
	nextHealAt: number
}

export const planNotFoundHeal = (s: NotFoundHealState): NotFoundHealAction => {
	if (s.offsetAdvanced) return 'reset'
	if (s.notFoundStreak < NOT_FOUND_HEAL_AFTER_STREAK) return 'wait'
	if (s.healInFlight || s.now < s.nextHealAt) return 'wait'
	if (s.healAttempts >= NOT_FOUND_MAX_HEAL_ATTEMPTS) return 'halt'
	return 'heal'
}
