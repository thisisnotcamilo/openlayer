import { Effect } from 'effect'

import { GitHubService } from '../../../../effects/services/github/github.service'
import { effectOrpcBase } from '../../../effect-base'

export const getGitHubConnectionProcedure = effectOrpcBase.integrations.github.getConnection.effect(function* ({
	input,
	errors,
}) {
	const github = yield* GitHubService
	const connection = yield* github.getConnection({ connectionId: input.connectionId }).pipe(
		Effect.catchTags({
			GitHubConnectionNotFoundError: () => Effect.fail(errors.NOT_FOUND()),
			GitHubIntegrationUnavailableError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
		}),
	)
	return { connection }
})
