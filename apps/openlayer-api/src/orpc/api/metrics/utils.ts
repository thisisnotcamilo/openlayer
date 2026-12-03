import {
	addDays,
	enumerateBuckets,
	historyStart,
	type MetricsBucket,
	type MetricsRangeInput,
	parseDayKey,
	TRAILING_LEAD_IN_DAYS,
} from '@openlayer/openlayer-api-contract/api/metrics/range'
import { type SQL, sql } from 'drizzle-orm'
import { Effect } from 'effect'

import {
	type PersonSpendAnalyticsRowInvalid,
	PersonSpendAnalyticsUnavailable,
} from '../../../effects/services/metrics/person-spend-analytics.service'

/**
 * The base captures this 5xx again and a bag error arrives `defined: false`, so the domain error
 * travels as `cause` to give that log line context.
 */
export function mapPersonSpendErrorToResponse<TServiceUnavailable, TInternalError>(
	error: PersonSpendAnalyticsUnavailable | PersonSpendAnalyticsRowInvalid,
	errors: {
		SERVICE_UNAVAILABLE: (options: { cause: unknown }) => TServiceUnavailable
		INTERNAL_SERVER_ERROR: (options: { cause: unknown }) => TInternalError
	},
): Effect.Effect<never, TServiceUnavailable | TInternalError> {
	return Effect.fail(
		error instanceof PersonSpendAnalyticsUnavailable && error.retryable
			? errors.SERVICE_UNAVAILABLE({ cause: error })
			: errors.INTERNAL_SERVER_ERROR({ cause: error }),
	)
}

export function formatDate(d: Date, offsetMinutes: number): string {
	const adjustedTime = d.getTime() - offsetMinutes * 60 * 1000
	const adjustedDate = new Date(adjustedTime)

	const year = adjustedDate.getUTCFullYear()
	const month = String(adjustedDate.getUTCMonth() + 1).padStart(2, '0')
	const day = String(adjustedDate.getUTCDate()).padStart(2, '0')
	return `${year}-${month}-${day}`
}

export function calculateDateRange(range: '7d' | '30d' | '90d'): {
	startDate: Date
	endDate: Date
	startTimestamp: bigint
	endTimestamp: bigint
} {
	const days = range === '7d' ? 7 : range === '30d' ? 30 : 90

	const startDate = new Date()
	startDate.setDate(startDate.getDate() - days)

	const endDate = new Date()

	const startTimestamp = BigInt(startDate.getTime())
	const endTimestamp = BigInt(endDate.getTime())

	return {
		startDate,
		endDate,
		startTimestamp,
		endTimestamp,
	}
}

export function getUtcIsoWeekMonday(date: Date): Date {
	const d = new Date(date)
	const day = d.getUTCDay()
	const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1)
	d.setUTCDate(diff)
	d.setUTCHours(0, 0, 0, 0)
	return d
}

export function calculateWeekRange(weeks: number): {
	startDate: Date
	endDate: Date
	startTimestamp: bigint
	endTimestamp: bigint
} {
	const now = new Date()
	// Every caller timezone is at most one day ahead of UTC, so the next UTC midnight is in the caller's current day or later.
	const endDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))

	const startDate = new Date(now)
	startDate.setDate(startDate.getDate() - weeks * 7)

	const startTimestamp = BigInt(startDate.getTime())
	const endTimestamp = BigInt(endDate.getTime())

	return {
		startDate,
		endDate,
		startTimestamp,
		endTimestamp,
	}
}

/** Postgres drivers return dates as strings or Date objects depending on configuration. */
export function bucketKey(value: string | Date): string {
	return value instanceof Date ? formatDate(value, 0) : String(value)
}

export function bucketKeySql(epochMsColumn: SQL, bucket: MetricsBucket, offsetMinutes: number): SQL {
	return sql`DATE_TRUNC(${bucket}, to_timestamp(${epochMsColumn} / 1000) AT TIME ZONE 'UTC' - INTERVAL '1 minute' * ${offsetMinutes})::date`
}

// The spend numerator is agent-only, and `IS DISTINCT FROM` keeps legacy rows whose attribution is NULL.
export function excludeKnownHumanCommits(attributionMethod: SQL = sql`attribution_method`): SQL {
	return sql`AND ${attributionMethod} IS DISTINCT FROM 'human'`
}

export interface ResolvedMetricsRange {
	startTimestamp: bigint
	endTimestamp: bigint
	bucketKeys: string[]
	inRangeBucketKeys: string[]
	bucket: MetricsBucket
	offsetMinutes: number
	startDate: string
	endDate: string
}

export function resolveMetricsRange(
	input: MetricsRangeInput,
	options: { leadInBuckets?: number } = {},
): ResolvedMetricsRange {
	const { from, to, bucket } = input
	const offsetMinutes = input.timezoneOffset ?? 0

	// A weekly ratio divides a whole week by a whole week, so it needs no lead-in.
	const leadIn = bucket === 'day' ? (options.leadInBuckets ?? 0) : 0
	const queryFrom = leadIn > 0 ? addDays(from, -leadIn) : from

	// getTimezoneOffset is positive west of UTC, so a local midnight happens at real time `naive + offset`.
	const toLocalStartMs = (key: string) => (parseDayKey(key) ?? 0) + offsetMinutes * 60_000

	const bucketKeys = enumerateBuckets(queryFrom, to, bucket)
	const inRangeBucketKeys = enumerateBuckets(from, to, bucket)

	return {
		startTimestamp: BigInt(toLocalStartMs(queryFrom)),
		endTimestamp: BigInt(toLocalStartMs(to) + 86_399_999),
		bucketKeys,
		inRangeBucketKeys,
		bucket,
		offsetMinutes,
		startDate: from,
		endDate: to,
	}
}

export const RATIO_LEAD_IN = { leadInBuckets: TRAILING_LEAD_IN_DAYS } as const

export interface HistoryWindow {
	earliestDate: string
	latestDate: string
	startTimestamp: bigint
	endTimestamp: bigint
}

export function resolveHistoryWindow(offsetMinutes: number): HistoryWindow {
	const latestDate = formatDate(new Date(), offsetMinutes)
	const earliestDate = historyStart(latestDate)
	const toLocalStartMs = (key: string) => (parseDayKey(key) ?? 0) + offsetMinutes * 60_000
	return {
		earliestDate,
		latestDate,
		startTimestamp: BigInt(toLocalStartMs(earliestDate)),
		endTimestamp: BigInt(toLocalStartMs(latestDate) + 86_399_999),
	}
}

export function getIsWeekend(d: Date, offsetMinutes: number): boolean {
	const adjustedTime = d.getTime() - offsetMinutes * 60 * 1000
	const adjustedDate = new Date(adjustedTime)

	const dayOfWeek = adjustedDate.getUTCDay()
	return dayOfWeek === 0 || dayOfWeek === 6
}
