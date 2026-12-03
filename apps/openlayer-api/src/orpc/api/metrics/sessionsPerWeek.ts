import { sql } from 'drizzle-orm'

import { apiBase } from '../../base'
import { calculateWeekRange, formatDate, getUtcIsoWeekMonday } from './utils'

export const sessionsPerWeekProcedure = apiBase.metrics.sessionsPerWeek.handler(async ({ context, input }) => {
	const { db } = context.services
	const offset = input.timezoneOffset ?? 0

	const { startDate, endDate, startTimestamp, endTimestamp } = calculateWeekRange(input.weeks)

	const results = await db.execute<{
		week_start: string
		sessions: string
	}>(sql`
			SELECT
				DATE_TRUNC('week', to_timestamp(created_at / 1000) AT TIME ZONE 'UTC' - INTERVAL '1 minute' * ${offset})::date as week_start,
				COUNT(*)::text as sessions
			FROM sessions
			WHERE created_at >= ${startTimestamp}
				AND created_at <= ${endTimestamp}
			GROUP BY week_start
			ORDER BY week_start
		`)

	const resultMap = new Map<string, number>(
		(results as Array<{ week_start: string | Date; sessions: string }>).map((row) => [
			row.week_start instanceof Date ? formatDate(row.week_start, 0) : String(row.week_start),
			Number.parseInt(row.sessions, 10),
		]),
	)

	const data: Array<{ weekStart: string; sessions: number }> = []
	const startMonday = getUtcIsoWeekMonday(startDate)
	const endMonday = getUtcIsoWeekMonday(endDate)

	for (let d = new Date(startMonday); d <= endMonday; d.setDate(d.getDate() + 7)) {
		const weekStr = formatDate(d, 0)
		data.push({
			weekStart: weekStr,
			sessions: resultMap.get(weekStr) ?? 0,
		})
	}

	const total = data.reduce((sum, d) => sum + d.sessions, 0)

	return {
		data,
		total,
		startDate: formatDate(startMonday, 0),
		endDate: formatDate(endMonday, 0),
	}
})
