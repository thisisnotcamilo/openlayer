import { taskOrganizationAclSelectSchema } from '@openlayer/db/tables/task-organization-acl'
import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const UpdateOrgSharingInputSchema = z.object({
	taskId: z.uuidv7(),
	permissionLevel: z.enum(['read', 'edit']).nullable(), // 'read' or 'edit' = share, null = unshare
})

const UpdateOrgSharingOutputSchema = z.object({
	transactionId: z.string(),
	acl: taskOrganizationAclSelectSchema.nullable(), // null when unshared
})

export const updateOrgSharingContract = contractBuilder
	.input(UpdateOrgSharingInputSchema)
	.output(UpdateOrgSharingOutputSchema)
