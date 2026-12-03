import { Effect } from 'effect'

import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { changeMembership } from './change-membership'

export const adminRemoveUserProcedure = effectOrpcBaseForOrganizationAdmin.auth.admin.users.remove.effect(function* ({
	context,
	input,
	errors,
}) {
	const result = yield* changeMembership(context.auth, { type: 'remove', userId: input.userId }).pipe(
		Effect.mapError((cause) => errors.INTERNAL_SERVER_ERROR({ cause })),
	)
	if (result.ok) return { success: true }
	switch (result.refusal) {
		case 'self_change':
			return yield* Effect.fail(
				errors.CANNOT_REMOVE_SELF({ data: { message: 'Cannot remove yourself from the organization' } }),
			)
		case 'last_admin':
			return yield* Effect.fail(
				errors.LAST_ADMIN({ data: { message: 'Cannot remove the last admin from the organization' } }),
			)
		case 'not_admin':
			return yield* Effect.fail(errors.FORBIDDEN())
		default:
			return yield* Effect.fail(errors.USER_NOT_FOUND({ data: { message: 'User not found in organization' } }))
	}
})
