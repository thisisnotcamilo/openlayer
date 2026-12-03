import {
	WorkspaceRepositoryActorSnapshotSchema,
	WorkspaceRepositoryStatusIdentitySchema,
} from '@openlayer/schemas/zod/project-workspace'
import z from 'zod/v4'

import { contractBuilder } from '../../contract-builder'

const GetWorkspaceRepositoryStatusInputSchema = WorkspaceRepositoryStatusIdentitySchema

const GetWorkspaceRepositoryStatusOutputSchema = z.object({
	repositoryStatus: WorkspaceRepositoryActorSnapshotSchema,
})

export const getWorkspaceRepositoryStatusContract = contractBuilder
	.input(GetWorkspaceRepositoryStatusInputSchema)
	.output(GetWorkspaceRepositoryStatusOutputSchema)
