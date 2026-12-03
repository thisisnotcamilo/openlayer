import { sql } from 'drizzle-orm'

import { apiBase } from '../../base'
import { calculateWeekRange, formatDate, getUtcIsoWeekMonday } from './utils'

export const weeklyActiveUsersProcedure = apiBase.metrics.weeklyActiveUsers.handler(async ({ context, input }) => {
	const { db } = context.services
	const offset = input.timezoneOffset ?? 0

	const { startDate, endDate, startTimestamp, endTimestamp } = calculateWeekRange(input.weeks)

	const results = await db.execute<{
		week_start: string
		users: string
	}>(sql`
			SELECT
				week_start,
				COUNT(DISTINCT user_id)::text as users
			FROM (
				SELECT
					DATE_TRUNC('week', to_timestamp(created_at / 1000) AT TIME ZONE 'UTC' - INTERVAL '1 minute' * ${offset})::date as week_start,
					resource_owner_user_id as user_id
				FROM sessions
				WHERE created_at >= ${startTimestamp}
					AND created_at <= ${endTimestamp}
				UNION ALL
				SELECT
					DATE_TRUNC('week', to_timestamp(created_at / 1000) AT TIME ZONE 'UTC' - INTERVAL '1 minute' * ${offset})::date as week_start,
					resource_owner_user_id as user_id
				FROM tasks
				WHERE created_at >= ${startTimestamp}
					AND created_at <= ${endTimestamp}
			) combined
			GROUP BY week_start
			ORDER BY week_start
		`)

	const resultMap = new Map<string, number>(
		(results as Array<{ week_start: string | Date; users: string }>).map((row) => [
			row.week_start instanceof Date ? formatDate(row.week_start, 0) : String(row.week_start),
			Number.parseInt(row.users, 10),
		]),
	)

	const data: Array<{ weekStart: string; users: number }> = []
	const startMonday = getUtcIsoWeekMonday(startDate)
	const endMonday = getUtcIsoWeekMonday(endDate)

	for (let d = new Date(startMonday); d <= endMonday; d.setDate(d.getDate() + 7)) {
		const weekStr = formatDate(d, 0)
		data.push({
			weekStart: weekStr,
			users: resultMap.get(weekStr) ?? 0,
		})
	}

	const averageWeekly = data.length > 0 ? Math.round(data.reduce((sum, d) => sum + d.users, 0) / data.length) : 0

	return {
		data,
		averageWeekly,
		startDate: formatDate(startMonday, 0),
		endDate: formatDate(endMonday, 0),
	}
})
