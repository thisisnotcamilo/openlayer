import { Effect } from 'effect'

import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { changeMembership } from './change-membership'

export const adminUpdateUserRoleProcedure = effectOrpcBaseForOrganizationAdmin.auth.admin.users.updateRole.effect(
	function* ({ context, input, errors }) {
		const result = yield* changeMembership(context.auth, {
			type: 'changeRole',
			userId: input.userId,
			role: input.roleSlug,
		}).pipe(Effect.mapError((cause) => errors.INTERNAL_SERVER_ERROR({ cause })))
		if (result.ok) return { success: true }
		switch (result.refusal) {
			case 'self_change':
				return yield* Effect.fail(
					errors.CANNOT_DEMOTE_SELF({ data: { message: 'Cannot demote yourself from admin role' } }),
				)
			case 'last_admin':
				return yield* Effect.fail(
					errors.LAST_ADMIN({ data: { message: 'Cannot demote the last active admin in the organization' } }),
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
