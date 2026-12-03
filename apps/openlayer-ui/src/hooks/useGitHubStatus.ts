import type { GetGitHubStatusOutput } from '@openlayer/openlayer-api-contract/api/integrations/github/get-status'
import { useQuery } from '@tanstack/react-query'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useOpenlayerApi } from '@/orpc/client'

/**
 * Null while the answer is not in: the query has not landed, it failed, or the GitHub tab
 * experiment is off for this reader. Also null when the server has no GitHub App, since nobody
 * on the team can connect one. Nothing GitHub-shaped renders on null, so a surface
 * cannot ask for a connection it cannot judge.
 */
export function useGitHubStatus(): GetGitHubStatusOutput | null {
	const enabled = useSettingsStore((state) => state.githubPrPanelEnabled)
	const { queryClient } = useOpenlayerApi()
	const { data } = useQuery({
		...queryClient.integrations.github.getStatus.queryOptions({ input: {}, context: { silent: true } }),
		enabled,
		retry: false,
		staleTime: 60_000,
		refetchOnWindowFocus: true,
	})
	return enabled && data && data.status !== 'not_configured' ? data : null
}
