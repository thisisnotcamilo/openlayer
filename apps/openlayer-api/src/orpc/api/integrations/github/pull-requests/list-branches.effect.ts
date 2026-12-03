import { Effect } from 'effect'

import { effectOrpcBase } from '../../../../effect-base'
import { captureQueryFailure } from './capture-query-failure'
import { listPullRequestBranches } from './list-branches'

export const listPullRequestBranchesProcedure =
	effectOrpcBase.integrations.github.pullRequests.listPullRequestBranches.effect(function* ({
		input,
		context,
		errors,
	}) {
		const branches = yield* listPullRequestBranches({
			userId: context.auth.userId,
			scope: input,
		}).pipe(
			Effect.catchTags({
				PullRequestTargetUnresolvedError: (error) =>
					Effect.fail(errors.NOT_FOUND({ data: { message: error.reason } })),
				PostgresDbQueryError: (cause) =>
					captureQueryFailure('list_pull_request_branches')(cause).pipe(
						Effect.andThen(Effect.fail(errors.SERVICE_UNAVAILABLE())),
					),
				GitHubIntegrationUnavailableError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
			}),
		)

		return { branches }
	})
