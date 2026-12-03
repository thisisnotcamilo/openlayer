import type { OpenlayerApiOutputs } from '@openlayer/openlayer-api-contract/contract-router'
import { workspaceMaterializationIdentityKey } from '@openlayer/schemas/effect/project-workspace'

type WorkspaceStatus = OpenlayerApiOutputs['projectWorkspaces']['getStatus']
type Repository = WorkspaceStatus['materializations'][number]['repositories'][number]

export const projectWorkspaceRepositoryKey = (repository: Repository) =>
	`${workspaceMaterializationIdentityKey(repository.status)}\0${repository.status.repositoryIdentity}`
