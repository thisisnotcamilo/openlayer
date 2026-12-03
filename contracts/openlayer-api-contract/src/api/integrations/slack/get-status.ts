import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const GetSlackStatusInputSchema = z.object({}).optional()
const GetSlackStatusOutputSchema = z.object({
	/** False when the server has no Slack app credentials; the other fields are then all empty. */
	configured: z.boolean(),
	connected: z.boolean(),
	enabled: z.boolean(),
	needsReauth: z.boolean(),
	teamName: z.string().nullable(),
	lastErrorCode: z.string().nullable(),
})

export const getSlackStatusContract = contractBuilder
	.input(GetSlackStatusInputSchema)
	.output(GetSlackStatusOutputSchema)
