import { Effect } from 'effect'

import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { changeMembership } from './change-membership'

export const revokeAdminInvitationProcedure = effectOrpcBaseForOrganizationAdmin.auth.admin.invitations.revoke.effect(
	function* ({ context, input, errors }) {
		const result = yield* changeMembership(context.auth, {
			type: 'revokeInvitation',
			membershipId: input.invitationId,
		}).pipe(Effect.mapError((cause) => errors.INTERNAL_SERVER_ERROR({ cause })))
		if (result.ok) return { success: true }
		if (result.refusal === 'not_admin') return yield* Effect.fail(errors.FORBIDDEN())
		return yield* Effect.fail(errors.INVITATION_NOT_FOUND({ data: { message: 'Invitation not found' } }))
	},
)
