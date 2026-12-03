import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const ArtifactInfoInputSchema = z.object({ artifactId: z.uuid() })

const ArtifactInfoOutputSchema = z.object({
	exists: z.literal(true),
	accessible: z.literal(true),
})

export const artifactInfoContract = contractBuilder.input(ArtifactInfoInputSchema).output(ArtifactInfoOutputSchema)
