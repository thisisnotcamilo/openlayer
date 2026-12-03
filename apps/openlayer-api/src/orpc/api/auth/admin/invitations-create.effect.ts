import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { changeMembership } from './change-membership'

/** Tells an open invitation apart from a membership, both of which the policy refuses as already_member. */
const openInvitationId = (email: string) =>
	Effect.gen(function* () {
		const { directory } = yield* Identity
		const user = yield* directory.findUserByEmail(email)
		if (!user) return null
		const member = yield* directory.getMember({ userId: user.id })
		return member?.status === 'invited' ? member.membershipId : null
	})

export const createAdminInvitationProcedure = effectOrpcBaseForOrganizationAdmin.auth.admin.invitations.create.effect(
	function* ({ context, input, errors }) {
		const { auth } = context
		const logAnnotations = {
			email: input.email,
			actingAdminUserId: auth.userId,
		}

		yield* Effect.annotateCurrentSpan({
			email: input.email,
			acting_admin_user_id: auth.userId,
		})

		const result = yield* changeMembership(auth, {
			type: 'invite',
			email: input.email,
			role: input.roleSlug,
			expiresInDays: input.expiresInDays,
		}).pipe(
			Effect.withSpan('identity.invite', {
				attributes: {
					email: input.email,
					acting_admin_user_id: auth.userId,
				},
			}),
			Effect.mapError((cause) => errors.INTERNAL_SERVER_ERROR({ cause })),
		)

		if (result.ok) {
			const invitation = result.member
			if (!invitation)
				return yield* Effect.die(new Error('The invited membership was not found after the invitation'))
			yield* Effect.logInfo('Admin invitation created').pipe(
				Effect.annotateLogs({ ...logAnnotations, invitationId: invitation.membershipId }),
			)
			return {
				invitation: { id: invitation.membershipId, email: invitation.user.email, state: 'pending' },
				setupLink: result.setupLink,
			}
		}

		if (result.refusal !== 'already_member') return yield* Effect.fail(errors.FORBIDDEN())

		const invitationId = yield* openInvitationId(input.email).pipe(
			Effect.mapError((cause) => errors.INTERNAL_SERVER_ERROR({ cause })),
		)
		if (invitationId !== null) {
			yield* Effect.logInfo('Admin invitation skipped because email is already invited').pipe(
				Effect.annotateLogs(logAnnotations),
			)
			return yield* Effect.fail(
				errors.ALREADY_INVITED({
					data: { message: 'This email address already has an open invitation', invitationId },
				}),
			)
		}
		yield* Effect.logInfo('Admin invitation skipped because user is already a member').pipe(
			Effect.annotateLogs(logAnnotations),
		)
		return yield* Effect.fail(
			errors.ALREADY_A_MEMBER({
				data: { message: 'This user is already a member of the organization' },
			}),
		)
	},
)
