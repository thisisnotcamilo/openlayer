import { useQuery } from '@tanstack/react-query'

import { useOpenlayerApi } from '@/orpc/client'

import type { MetricsRange } from './range'

/** Per-bucket spend by workflow mode backing ModeSpendCard. */
export function useModeSpendTrend(range: MetricsRange) {
	const { queryClient } = useOpenlayerApi()

	const timezoneOffset = new Date().getTimezoneOffset()

	return useQuery(
		queryClient.metrics.modeSpendTrend.queryOptions({
			input: { ...range, timezoneOffset },
		}),
	)
}
