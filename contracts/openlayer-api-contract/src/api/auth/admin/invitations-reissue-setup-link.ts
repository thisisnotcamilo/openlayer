import { StatusCodes } from 'http-status-codes'
import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const ReissueAdminInvitationSetupLinkInputSchema = z.object({
	invitationId: z.string(),
})

/** There is no mail server, so the admin hands the invitee this link to set a password. */
const ReissueAdminInvitationSetupLinkOutputSchema = z.object({
	setupLink: z.string(),
})

export const reissueAdminInvitationSetupLinkContract = contractBuilder
	.input(ReissueAdminInvitationSetupLinkInputSchema)
	.output(ReissueAdminInvitationSetupLinkOutputSchema)
	.errors({
		INVITATION_NOT_FOUND: {
			status: StatusCodes.NOT_FOUND,
			data: z.object({ message: z.string() }),
		},
		INVITATION_EXPIRED: {
			status: StatusCodes.CONFLICT,
			data: z.object({ message: z.string() }),
		},
		SETUP_LINK_UNAVAILABLE: {
			status: StatusCodes.CONFLICT,
			data: z.object({ message: z.string() }),
		},
	})
