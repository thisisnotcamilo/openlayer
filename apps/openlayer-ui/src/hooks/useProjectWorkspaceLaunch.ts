import { useQuery } from '@tanstack/react-query'

import { deriveProjectWorkspaceLaunchState, type ProjectWorkspaceLaunchState } from '@/lib/project-workspace-launch'
import { useOpenlayerApi } from '@/orpc/client'

// None of the project workspace tables sync through Electric, so this is a query;
// `TaskRepositorySourceSetupDialogWired` invalidates it when sources are saved.
export function useProjectWorkspaceLaunch(input: {
	readonly taskId: string | null
	readonly workspaceId: string | null
	readonly hostId: string
}): ProjectWorkspaceLaunchState | null {
	const { queryClient: api } = useOpenlayerApi()
	const enabled = input.taskId !== null && input.workspaceId !== null && input.hostId !== ''
	const query = useQuery({
		...api.projectWorkspaces.repositorySources.get.queryOptions({
			input: { taskId: input.taskId ?? '', hostId: input.hostId },
		}),
		enabled,
	})
	if (!enabled) return null
	return deriveProjectWorkspaceLaunchState({ data: query.data, error: query.error })
}
