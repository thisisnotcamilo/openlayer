import { Effect } from 'effect'

import { listProjects } from '../../../effects/project-workspace/project-operations'
import { effectOrpcBase } from '../../effect-base'

export const listProjectsV2Procedure = effectOrpcBase.projects.v2.list.effect(function* ({ input, context, errors }) {
	const projects = yield* listProjects({
		actor: { userId: context.auth.userId },
		archived: input.archived,
	}).pipe(
		Effect.catchTags({
			ProjectPersistenceUnavailable: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
			PostgresDbQueryError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
		}),
	)
	return { projects }
})
