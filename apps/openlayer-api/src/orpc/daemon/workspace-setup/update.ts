import { Access, hasAccess, loadTaskAccess } from '@openlayer/db/authz'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { WorkspaceSetupService } from '../../../effects/services/workspace-setup/workspace-setup.service'
import type { ApplyDaemonWorkspaceSetupProgressInput } from '../../../effects/services/workspace-setup/workspace-setup.types'
import { effectOrpcDaemonBase } from '../../effect-base'

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] }

export const updateDaemonWorkspaceSetupProcedure = effectOrpcDaemonBase.workspaceSetup.update.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	// Setup runs before the task's first session, so it needs the row's host and task prompt, not a session.
	const access = yield* postgres
		.run(() => loadTaskAccess(postgres.client, input.taskId, context.auth.userId))
		.pipe(Effect.catchTag('PostgresDbQueryError', (error) => mapPostgresErrorToResponse(error, errors)))
	if (!hasAccess(access, Access.prompt)) return yield* Effect.fail(errors.NOT_FOUND())
	const service = yield* WorkspaceSetupService
	const progressUpdate: Mutable<ApplyDaemonWorkspaceSetupProgressInput> = {
		authenticatedHostId: context.auth.hostId,
		rowId: input.rowId,
		taskId: input.taskId,
	}
	if (input.repo) progressUpdate.repo = input.repo
	if (input.workspaceState) progressUpdate.workspaceState = input.workspaceState
	if (input.error !== undefined) progressUpdate.error = input.error
	const result = yield* service.applyDaemonProgressUpdate(progressUpdate).pipe(
		Effect.tapError((error) => Effect.logError(error)),
		Effect.catchTags({
			WorkspaceSetupNotFoundError: () => Effect.fail(errors.NOT_FOUND()),
			WorkspaceSetupIntentRejectedError: (error) =>
				Effect.fail(
					errors.BAD_REQUEST({
						data: { message: `Workspace setup update rejected: ${error.reason}` },
					}),
				),
			WorkspaceSetupUnavailableError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
		}),
	)

	return { transactionId: result.transactionId }
})
