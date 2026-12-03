import { Effect } from 'effect'

import { GitHubService } from '../../../../effects/services/github/github.service'
import { effectOrpcBase } from '../../../effect-base'

export const listGitHubConnectionsProcedure = effectOrpcBase.integrations.github.listConnections.effect(function* ({
	errors,
}) {
	const github = yield* GitHubService
	const result = yield* github
		.listConnections()
		.pipe(Effect.catchTag('GitHubIntegrationUnavailableError', () => Effect.fail(errors.SERVICE_UNAVAILABLE())))
	return { enabled: result.enabled, connections: [...result.connections] }
})
