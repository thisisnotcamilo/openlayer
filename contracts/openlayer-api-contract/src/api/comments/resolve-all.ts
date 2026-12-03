import z from 'zod/v4'

import { contractBuilder } from '../../contract-builder'

const ResolveAllCommentsInputSchema = z.object({
	artifactId: z.uuid(),
})

const ResolveAllCommentsOutputSchema = z.object({
	success: z.boolean(),
	transactionId: z.string(),
	resolvedCount: z.number(),
})

export const resolveAllCommentsContract = contractBuilder
	.input(ResolveAllCommentsInputSchema)
	.output(ResolveAllCommentsOutputSchema)
