import { Effect } from 'effect'

import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { changeMembership } from './change-membership'

export const adminReactivateUserProcedure = effectOrpcBaseForOrganizationAdmin.auth.admin.users.reactivate.effect(
	function* ({ context, input, errors }) {
		const result = yield* changeMembership(context.auth, { type: 'reactivate', userId: input.userId }).pipe(
			Effect.mapError((cause) => errors.INTERNAL_SERVER_ERROR({ cause })),
		)
		if (result.ok) return { success: true as const }
		switch (result.refusal) {
			case 'status_unchanged':
				return yield* Effect.fail(
					errors.INVALID_STATE({ data: { message: 'User membership is not inactive' } }),
				)
			case 'not_admin':
				return yield* Effect.fail(errors.FORBIDDEN())
			default:
				return yield* Effect.fail(
					errors.USER_NOT_FOUND({ data: { message: 'User not found in organization' } }),
				)
		}
	},
)
