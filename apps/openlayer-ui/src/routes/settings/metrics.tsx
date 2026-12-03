import { type DateRange, DateRangeSelector } from '@openlayer/ui/components/charts/date-range-selector'
import { type WeekRange, WeekRangeSelector } from '@openlayer/ui/components/charts/week-range-selector'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'

import { ActiveUsersChartsCard } from '@/components/metrics/ActiveUsersChartsCard'
import { ActivityBarCard } from '@/components/metrics/ActivityBarCard'
import { useOpenlayerApi } from '@/orpc/client'

export const Route = createFileRoute('/settings/metrics')({
	component: TeamMetricsRoute,
})

function TeamMetricsRoute() {
	const [range, setRange] = useState<DateRange>('7d')
	const [weeks, setWeeks] = useState<WeekRange>(8)
	const { queryClient } = useOpenlayerApi()
	// Fetch only the active range - switching to an uncached range shows the
	// loading state; previously visited ranges return instantly from cache.
	const timezoneOffset = new Date().getTimezoneOffset()

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-row flex-wrap items-center gap-6">
				<div className="flex items-center gap-3">
					<span className="whitespace-nowrap text-sm text-muted-foreground">Daily charts</span>
					<DateRangeSelector value={range} onChange={setRange} />
				</div>
				<div className="flex items-center gap-3">
					<span className="whitespace-nowrap text-sm text-muted-foreground">Weekly charts</span>
					<WeekRangeSelector value={weeks} onChange={setWeeks} />
				</div>
			</div>

			<div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
				<ActivityBarCard
					title="Weekly active users"
					logComponent="WauChartCard"
					queryOptions={queryClient.metrics.weeklyActiveUsers.queryOptions({
						input: { weeks, timezoneOffset },
					})}
					xDataKey="weekStart"
					yDataKey="users"
					seriesLabel="Active users"
					color="var(--chart-1)"
					barCategoryGap="10%"
				/>
				<ActivityBarCard
					title="Sessions per week"
					logComponent="SessionsPerWeekCard"
					queryOptions={queryClient.metrics.sessionsPerWeek.queryOptions({
						input: { weeks, timezoneOffset },
					})}
					xDataKey="weekStart"
					yDataKey="sessions"
					seriesLabel="Sessions"
					color="var(--chart-3)"
					barCategoryGap="10%"
				/>
				<ActivityBarCard
					title="Daily active users"
					logComponent="DauChartCard"
					queryOptions={queryClient.metrics.dailyActiveUsers.queryOptions({
						input: { range, timezoneOffset },
					})}
					xDataKey="date"
					yDataKey="users"
					seriesLabel="Active users"
					color="var(--chart-4)"
					barCategoryGap="5%"
				/>
				<ActivityBarCard
					title="Sessions per day"
					logComponent="SessionsChartCard"
					queryOptions={queryClient.metrics.sessionsPerDay.queryOptions({ input: { range, timezoneOffset } })}
					xDataKey="date"
					yDataKey="sessions"
					seriesLabel="Sessions"
					color="var(--chart-2)"
					barCategoryGap="5%"
				/>
			</div>

			<ActiveUsersChartsCard weeks={weeks} />
		</div>
	)
}
