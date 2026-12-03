import { Effect } from 'effect'

import { SlackService } from '../../../../effects/services/slack/slack.service'
import { effectOrpcBase } from '../../../effect-base'

export const getSlackStatusProcedure = effectOrpcBase.integrations.slack.getStatus.effect(function* ({ errors }) {
	const slack = yield* SlackService
	const status = yield* slack
		.getStatus()
		.pipe(Effect.catchTag('SlackIntegrationUnavailableError', () => Effect.fail(errors.SERVICE_UNAVAILABLE())))
	return {
		configured: slack.configured,
		connected: status.connected,
		enabled: status.enabled,
		needsReauth: status.needsReauth,
		teamName: status.teamName ?? null,
		lastErrorCode: status.lastErrorCode ?? null,
	}
})
