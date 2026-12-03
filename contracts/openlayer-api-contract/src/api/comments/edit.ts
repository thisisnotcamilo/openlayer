import z from 'zod/v4'

import { contractBuilder } from '../../contract-builder'

const EditCommentInputSchema = z.object({
	commentId: z.uuid(),
	contentText: z.string().min(1),
	contentJson: z.unknown().optional(),
})

const EditCommentOutputSchema = z.object({
	success: z.boolean(),
	transactionId: z.string(),
})

export const editCommentContract = contractBuilder.input(EditCommentInputSchema).output(EditCommentOutputSchema)
