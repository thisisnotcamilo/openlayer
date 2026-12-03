import { Effect } from 'effect'

import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { changeMembership } from './change-membership'

export const adminDeactivateUserProcedure = effectOrpcBaseForOrganizationAdmin.auth.admin.users.deactivate.effect(
	function* ({ context, input, errors }) {
		const result = yield* changeMembership(context.auth, { type: 'deactivate', userId: input.userId }).pipe(
			Effect.mapError((cause) => errors.INTERNAL_SERVER_ERROR({ cause })),
		)
		if (result.ok) return { success: true as const }
		switch (result.refusal) {
			case 'self_change':
				return yield* Effect.fail(
					errors.CANNOT_DEACTIVATE_SELF({
						data: { message: 'Cannot deactivate yourself from the organization' },
					}),
				)
			case 'last_admin':
				return yield* Effect.fail(
					errors.LAST_ADMIN({
						data: { message: 'Cannot deactivate the last active admin in the organization' },
					}),
				)
			case 'status_unchanged':
				return yield* Effect.fail(errors.INVALID_STATE({ data: { message: 'User membership is not active' } }))
			case 'not_admin':
				return yield* Effect.fail(errors.FORBIDDEN())
			default:
				return yield* Effect.fail(
					errors.USER_NOT_FOUND({ data: { message: 'User not found in organization' } }),
				)
		}
	},
)
