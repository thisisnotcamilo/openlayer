import { Effect } from 'effect'

import { GitHubService } from '../../../../effects/services/github/github.service'
import { effectOrpcBase } from '../../../effect-base'

export const listGitHubRepositoriesProcedure = effectOrpcBase.integrations.github.listRepositories.effect(function* ({
	input,
	errors,
}) {
	const github = yield* GitHubService
	const repositories = yield* github.listRepositories({ connectionId: input.connectionId }).pipe(
		Effect.catchTags({
			GitHubConnectionNotFoundError: () => Effect.fail(errors.NOT_FOUND()),
			GitHubIntegrationUnavailableError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
		}),
	)
	return { repositories: [...repositories] }
})
