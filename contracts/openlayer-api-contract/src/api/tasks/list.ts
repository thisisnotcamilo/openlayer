import { taskSelectSchema } from '@openlayer/db/tables/tasks'
import z from 'zod/v4'

import { contractBuilder } from '../../contract-builder'

const ListTasksInputSchema = z.object({
	userId: z.string().optional().describe('Filter by resource owner user ID'),
	limit: z.number().int().positive().max(100).default(50).describe('Max results to return'),
	offset: z.number().int().nonnegative().default(0).describe('Number of results to skip'),
})

const ListTasksOutputSchema = z.object({
	rows: z.array(taskSelectSchema),
})

export const listTasksContract = contractBuilder.input(ListTasksInputSchema).output(ListTasksOutputSchema)
