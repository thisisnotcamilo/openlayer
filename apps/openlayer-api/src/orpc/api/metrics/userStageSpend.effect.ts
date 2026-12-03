import { Effect } from 'effect'

import { PersonSpendAnalytics } from '../../../effects/services/metrics/person-spend-analytics.service'
import { effectOrpcBaseForAdvancedMetrics } from '../../effect-base'
import { mapPersonSpendErrorToResponse, resolveMetricsRange } from './utils'

export const userStageSpendProcedure = effectOrpcBaseForAdvancedMetrics.metrics.userStageSpend.effect(function* ({
	input,
	errors,
}) {
	const analytics = yield* PersonSpendAnalytics
	const { startTimestamp, endTimestamp, startDate, endDate } = resolveMetricsRange(input)

	const data = yield* analytics
		.spendByPersonAndStage({
			startTimestamp,
			endTimestamp,
		})
		.pipe(
			Effect.catchTags({
				PersonSpendAnalyticsUnavailable: (error) => mapPersonSpendErrorToResponse(error, errors),
				PersonSpendAnalyticsRowInvalid: (error) => mapPersonSpendErrorToResponse(error, errors),
			}),
		)

	return { data: [...data], startDate, endDate }
})
