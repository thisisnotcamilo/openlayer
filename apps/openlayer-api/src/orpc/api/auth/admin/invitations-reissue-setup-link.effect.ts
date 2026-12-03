import { Effect } from 'effect'

import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { changeMembership } from './change-membership'

const EXPIRED_MESSAGE = 'This invitation expired. Invite the person again.'

export const reissueAdminInvitationSetupLinkProcedure =
	effectOrpcBaseForOrganizationAdmin.auth.admin.invitations.reissueSetupLink.effect(function* ({
		context,
		input,
		errors,
	}) {
		const result = yield* changeMembership(context.auth, {
			type: 'reissueSetupLink',
			membershipId: input.invitationId,
		}).pipe(Effect.mapError((cause) => errors.INTERNAL_SERVER_ERROR({ cause })))
		if (result.ok) {
			if (result.setupLink === null) return yield* Effect.die(new Error('The reissue returned no setup link'))
			return { setupLink: result.setupLink }
		}
		switch (result.refusal) {
			case 'not_admin':
				return yield* Effect.fail(errors.FORBIDDEN())
			case 'invitation_expired':
				// INVITATION_EXPIRED is also an accept answer, so client toasts show it; give them the sentence too.
				return yield* Effect.fail(
					errors.INVITATION_EXPIRED({ message: EXPIRED_MESSAGE, data: { message: EXPIRED_MESSAGE } }),
				)
			case 'has_account':
				return yield* Effect.fail(
					errors.SETUP_LINK_UNAVAILABLE({
						data: {
							message:
								'This person already has an account and signs in with their own password. If they forgot it, the operator can send them a new one with openlayer-admin password-link.',
						},
					}),
				)
			default:
				return yield* Effect.fail(errors.INVITATION_NOT_FOUND({ data: { message: 'Invitation not found' } }))
		}
	})
