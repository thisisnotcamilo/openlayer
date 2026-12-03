import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const DisconnectLinearInputSchema = z.object({}).optional()
const DisconnectLinearOutputSchema = z.object({
	success: z.boolean(),
})
export const disconnectLinearContract = contractBuilder
	.input(DisconnectLinearInputSchema)
	.output(DisconnectLinearOutputSchema)
