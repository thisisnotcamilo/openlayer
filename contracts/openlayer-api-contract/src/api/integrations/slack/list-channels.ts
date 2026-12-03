import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const ListSlackChannelsInputSchema = z.object({}).optional()
const SlackChannelSchema = z.object({
	id: z.string(),
	name: z.string(),
	isPrivate: z.boolean(),
})
const ListSlackChannelsOutputSchema = z.object({
	channels: z.array(SlackChannelSchema),
})

export const listSlackChannelsContract = contractBuilder
	.input(ListSlackChannelsInputSchema)
	.output(ListSlackChannelsOutputSchema)
