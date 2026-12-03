import type { OpenlayerApiOutputs } from '@openlayer/openlayer-api-contract/contract-router'

import { missingRepositorySources, repositorySourceSummary } from '@/lib/repository-sources'

export type ProjectWorkspaceRepositorySources = OpenlayerApiOutputs['projectWorkspaces']['repositorySources']['get']

type ProjectWorkspaceLaunchStatus = 'loading' | 'error' | 'needs-sources' | 'sources-chosen' | 'placed'

export interface ProjectWorkspaceLaunchState {
	readonly status: ProjectWorkspaceLaunchStatus
	readonly repositories: ProjectWorkspaceRepositorySources['repositories']
	readonly missingRepositoryIdentities: readonly string[]
	readonly sourceSummary: string | null
	readonly plannedDirectory: string | null
	readonly errorMessage: string | null
}

const EMPTY_STATE: Omit<ProjectWorkspaceLaunchState, 'status'> = {
	repositories: [],
	missingRepositoryIdentities: [],
	sourceSummary: null,
	plannedDirectory: null,
	errorMessage: null,
}

export function deriveProjectWorkspaceLaunchState(input: {
	readonly data: ProjectWorkspaceRepositorySources | undefined
	readonly error: Error | null
}): ProjectWorkspaceLaunchState {
	if (input.error) return { ...EMPTY_STATE, status: 'error', errorMessage: input.error.message }
	if (!input.data) return { ...EMPTY_STATE, status: 'loading' }
	const { data } = input
	const missingRepositoryIdentities = missingRepositorySources(data.sources)
	return {
		status: projectWorkspaceLaunchStatus(data.placementExists, missingRepositoryIdentities),
		repositories: data.repositories,
		missingRepositoryIdentities,
		sourceSummary: repositorySourceSummary(data.sources),
		plannedDirectory: data.sessionDirectory,
		errorMessage: null,
	}
}

function projectWorkspaceLaunchStatus(
	placementExists: boolean,
	missingRepositoryIdentities: readonly string[],
): ProjectWorkspaceLaunchStatus {
	if (placementExists) return 'placed'
	if (missingRepositoryIdentities.length > 0) return 'needs-sources'
	return 'sources-chosen'
}
