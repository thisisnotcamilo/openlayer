import { StatusCodes } from 'http-status-codes'
import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const ArtifactPublicPermissionSchema = z.enum(['off', 'view', 'comment'])

const UpdateArtifactSharingInputSchema = z.object({
	artifactId: z.uuidv7(),
	permission: ArtifactPublicPermissionSchema,
})

const UpdateArtifactSharingOutputSchema = z.object({
	transactionId: z.string(),
	shareKey: z.string().nullable(),
	permission: ArtifactPublicPermissionSchema,
})

export const updateArtifactSharingContract = contractBuilder
	.input(UpdateArtifactSharingInputSchema)
	.output(UpdateArtifactSharingOutputSchema)
	.errors({
		FEATURE_DISABLED_BY_ORG: {
			status: StatusCodes.FORBIDDEN,
			data: z.object({ message: z.string() }),
		},
	})
