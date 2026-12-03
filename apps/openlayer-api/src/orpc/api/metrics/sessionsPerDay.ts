import { sql } from 'drizzle-orm'

import { apiBase } from '../../base'
import { calculateDateRange, formatDate, getIsWeekend } from './utils'

export const sessionsPerDayProcedure = apiBase.metrics.sessionsPerDay.handler(async ({ context, input }) => {
	const { db } = context.services
	const offset = input.timezoneOffset ?? 0

	const { startDate, endDate, startTimestamp, endTimestamp } = calculateDateRange(input.range)

	const results = await db.execute<{
		date: string
		sessions: string
	}>(sql`
			SELECT
				DATE(to_timestamp(created_at / 1000) AT TIME ZONE 'UTC' - INTERVAL '1 minute' * ${offset}) as date,
				COUNT(*)::text as sessions
			FROM sessions
			WHERE created_at >= ${startTimestamp}
				AND created_at <= ${endTimestamp}
			GROUP BY date
			ORDER BY date
		`)

	const resultMap = new Map<string, number>(
		(results as Array<{ date: string | Date; sessions: string }>).map((row) => {
			const dateStr = row.date instanceof Date ? formatDate(row.date, 0) : String(row.date)
			return [dateStr, Number.parseInt(row.sessions, 10)]
		}),
	)

	const data: Array<{ date: string; sessions: number; isWeekend: boolean }> = []
	let total = 0
	for (let d = new Date(startDate); d <= endDate; d.setUTCDate(d.getUTCDate() + 1)) {
		const dateStr = formatDate(d, offset)
		const isWeekend = getIsWeekend(d, offset)
		const sessionCount = resultMap.get(dateStr) ?? 0
		total += sessionCount

		data.push({
			date: dateStr,
			sessions: sessionCount,
			isWeekend,
		})
	}

	return {
		data,
		total,
		startDate: formatDate(startDate, offset),
		endDate: formatDate(endDate, offset),
	}
})
