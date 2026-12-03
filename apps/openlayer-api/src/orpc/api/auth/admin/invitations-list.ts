import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { apiBaseForOrganizationAdmin } from '../../../base'

const isoOf = (epochMs: number) => new Date(epochMs).toISOString()

export const listAdminInvitationsProcedure = apiBaseForOrganizationAdmin.auth.admin.invitations.list.handler(
	async ({ context }) => {
		const invitations = await context.services.effectRuntime.runPromise(
			Effect.gen(function* () {
				const identity = yield* Identity
				return yield* identity.directory.listMembers({
					statuses: ['invited'],
				})
			}),
		)

		return {
			invitations: invitations.map((invitation) => ({
				id: invitation.membershipId,
				email: invitation.user.email,
				state: invitation.invitationExpired ? 'expired' : 'pending',
				roleSlug: invitation.role,
				createdAt: isoOf(invitation.createdAt),
				expiresAt: invitation.invitationExpiresAt === null ? undefined : isoOf(invitation.invitationExpiresAt),
			})),
		}
	},
)
