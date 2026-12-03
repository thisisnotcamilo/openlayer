import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@openlayer/ui/components/card'
import { ChartEmptyState, ChartLoadingState } from '@openlayer/ui/components/charts/chart-states'
import { HorizontalBarChart } from '@openlayer/ui/components/charts/horizontal-bar-chart'
import { cn } from '@openlayer/ui/lib/utils'
import { isDefinedError } from '@orpc/client'
import { type QueryKey, type UseQueryOptions, useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'

import { logger } from '@/lib/logger'

interface ActivitySeries {
	data: Array<Record<string, unknown>>
	startDate: string
	endDate: string
}

export interface ActivityBarCardProps<TData extends ActivitySeries, TError> {
	className?: string
	title: string
	logComponent: string
	queryOptions: UseQueryOptions<TData, TError, TData, QueryKey>
	xDataKey: string
	yDataKey: string
	seriesLabel: string
	color: string
	barCategoryGap: string
}

export function ActivityBarCard<TData extends ActivitySeries, TError>({
	className,
	title,
	logComponent,
	queryOptions,
	xDataKey,
	yDataKey,
	seriesLabel,
	color,
	barCategoryGap,
}: ActivityBarCardProps<TData, TError>) {
	const { data: series, isLoading, error } = useQuery(queryOptions)

	if (error) {
		logger.error(error, { component: logComponent, error_code: isDefinedError(error) ? error.code : 'unknown' })
		return (
			<Card className={cn('p-4', className)}>
				<CardHeader>
					<CardTitle>{title}</CardTitle>
					<CardDescription>Could not load</CardDescription>
				</CardHeader>
				<CardContent>
					<p className="text-muted-foreground">
						This chart could not be loaded. Reload the page to try again.
					</p>
				</CardContent>
			</Card>
		)
	}

	const startDateFormatted = series?.startDate ? format(series.startDate, 'EEEE MMM do') : undefined
	const endDateFormatted = series?.endDate ? format(series.endDate, 'EEEE MMM do') : undefined
	const isEmpty = series?.data.length === 0
	const data = series?.data ?? []

	return (
		<Card className={cn('p-4', className)}>
			<CardHeader>
				<CardTitle>{title}</CardTitle>
				<CardDescription>
					{startDateFormatted && endDateFormatted
						? `${startDateFormatted} - ${endDateFormatted}`
						: 'Loading…'}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{isEmpty ? (
					<ChartEmptyState />
				) : isLoading ? (
					<ChartLoadingState />
				) : (
					<HorizontalBarChart
						data={data}
						xDataKey={xDataKey}
						yDataKeys={[yDataKey]}
						roundedBars={false}
						barCategoryGap={barCategoryGap}
						config={{
							[yDataKey]: {
								label: seriesLabel,
								color,
							},
						}}
						showLegend={true}
						allowDecimals={false}
						yAxisHeadroom={0.2}
					/>
				)}
			</CardContent>
		</Card>
	)
}
