import { Effect } from 'effect'

import { readGitHubStatusInput } from '../../../../effects/services/github/github.persistence'
import { GitHubService } from '../../../../effects/services/github/github.service'
import { deriveGitHubStatus } from '../../../../effects/services/github/github.status'
import { isOrganizationAdmin } from '../../../base'
import { effectOrpcBase } from '../../../effect-base'

export const getGitHubStatusProcedure = effectOrpcBase.integrations.github.getStatus.effect(function* ({
	context,
	errors,
}) {
	const github = yield* GitHubService
	if (!github.configured) return { status: 'not_configured', isAdmin: isOrganizationAdmin(context.auth) }
	const input = yield* readGitHubStatusInput().pipe(
		Effect.catchTag('GitHubIntegrationUnavailableError', () => Effect.fail(errors.SERVICE_UNAVAILABLE())),
	)
	return { status: deriveGitHubStatus(input), isAdmin: isOrganizationAdmin(context.auth) }
})
