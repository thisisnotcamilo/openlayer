import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const GetUserInfoInputSchema = z.object({}).optional()

const GetUserInfoOutputSchema = z.object({
	userId: z.string(),
	role: z.string(),
	roles: z.array(z.string()),
	advancedMetricsVisible: z.boolean(),
	commitTrackingEnabled: z.boolean(),
	prTrackingEnabled: z.boolean(),
})

export const getUserInfoContract = contractBuilder.input(GetUserInfoInputSchema).output(GetUserInfoOutputSchema)
