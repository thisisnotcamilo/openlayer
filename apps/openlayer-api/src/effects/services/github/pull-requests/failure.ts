import { Effect } from 'effect'

import { GitHubIntegrationUnavailableError } from '../github.errors'

export const capturePullRequestFailure = (operation: string) => (cause: unknown) =>
	Effect.logError('GitHub pull request operation failed', cause).pipe(
		Effect.annotateLogs({ integration: 'github', operation }),
		Effect.andThen(Effect.fail(new GitHubIntegrationUnavailableError({ cause }))),
	)
