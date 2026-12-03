import { loadDaemonWorksOnTask } from '@openlayer/db/authz'
import { Effect } from 'effect'

import { readTaskWorkspaceContext } from '../../../effects/project-workspace/task-workspace-context'
import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'

export const getTaskWorkspaceContextProcedure = effectOrpcDaemonBase.projectWorkspaces.getTaskWorkspaceContext.effect(
	function* ({ input, context, errors }) {
		const postgres = yield* PostgresDb
		const worksOnTask = yield* postgres
			.run(() => loadDaemonWorksOnTask(postgres.client, input.taskId, context.auth))
			.pipe(Effect.catchTag('PostgresDbQueryError', (error) => mapPostgresErrorToResponse(error, errors)))
		if (!worksOnTask) return yield* Effect.fail(errors.NOT_FOUND())
		return yield* readTaskWorkspaceContext({ actor: context.auth, taskId: input.taskId }).pipe(
			Effect.catchTags({
				TaskNotFoundError: () => Effect.fail(errors.NOT_FOUND()),
				ProjectNotFound: () => Effect.fail(errors.NOT_FOUND()),
				WorkspaceRepositoryProgressInvalid: () => Effect.fail(errors.INTERNAL_SERVER_ERROR()),
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
			}),
		)
	},
)
