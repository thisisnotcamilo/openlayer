import { Effect } from 'effect'

import { WorkspaceSetupService } from '../../../effects/services/workspace-setup/workspace-setup.service'
import { effectOrpcBase } from '../../effect-base'
import { requireStepIntentAccess } from './require-step-intent-access'

export const skipWorkspaceSetupStepProcedure = effectOrpcBase.workspaceSetup.skipStep.effect(function* ({
	input,
	context,
	errors,
}) {
	const service = yield* WorkspaceSetupService
	yield* requireStepIntentAccess(input, context.auth.userId, errors)

	const result = yield* service
		.applySkipIntent({
			userId: context.auth.userId,
			taskId: input.taskId,
			hostId: input.hostId,
			localPath: input.localPath,
			stage: input.stage,
		})
		.pipe(
			Effect.tapError((error) => Effect.logError(error)),
			Effect.catchTags({
				WorkspaceSetupNotFoundError: () => Effect.fail(errors.NOT_FOUND()),
				WorkspaceSetupIntentRejectedError: (error) =>
					Effect.fail(
						errors.BAD_REQUEST({
							data: { message: `Setup skip rejected: ${error.reason}` },
						}),
					),
				WorkspaceSetupUnavailableError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
			}),
		)

	return { transactionId: result.transactionId }
})
