import z from 'zod/v4'

import { contractBuilder } from '../../contract-builder'

const ArtifactVersionDescriptorSchema = z.object({
	kind: z.literal('archived'),
	id: z.uuid(),
	label: z.string(),
	versionNumber: z.number().int().positive(),
	contentHash: z.string(),
	createdAt: z.number().int().nonnegative(),
	createdBy: z.string(),
})

const LatestArtifactVersionDescriptorSchema = z.object({
	kind: z.literal('latest'),
	id: z.literal('latest'),
	label: z.literal('Latest'),
	contentHash: z.string(),
	createdAt: z.number().int().nonnegative(),
})

const ListArtifactVersionsInputSchema = z.object({ artifactId: z.uuid() })
const ListArtifactVersionsOutputSchema = z.object({
	latest: LatestArtifactVersionDescriptorSchema,
	archived: z.array(ArtifactVersionDescriptorSchema),
})

const GetArtifactVersionInputSchema = z.object({
	artifactId: z.uuid(),
	versionId: z.uuid(),
})
const GetArtifactVersionOutputSchema = ArtifactVersionDescriptorSchema.extend({ content: z.string() })

export const listArtifactVersionsContract = contractBuilder
	.input(ListArtifactVersionsInputSchema)
	.output(ListArtifactVersionsOutputSchema)

export const getArtifactVersionContract = contractBuilder
	.input(GetArtifactVersionInputSchema)
	.output(GetArtifactVersionOutputSchema)
