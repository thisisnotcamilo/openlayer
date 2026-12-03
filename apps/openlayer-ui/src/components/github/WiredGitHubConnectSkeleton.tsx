import type { PullRequestBranch } from '@openlayer/openlayer-api-contract/api/integrations/github/pull-requests/list-branches'
import type { FC } from 'react'

import { useConnectIntegrationAction } from '@/hooks/useConnectIntegrationAction'

import { GitHubConnectSkeleton } from './GitHubConnectSkeleton'

export const WiredGitHubConnectSkeleton: FC<{ branch: PullRequestBranch; isAdmin: boolean }> = ({
	branch,
	isAdmin,
}) => {
	const connect = useConnectIntegrationAction()
	return (
		<GitHubConnectSkeleton
			repoFullName={branch.repoFullName}
			branch={branch.branch}
			isAdmin={isAdmin}
			onConnect={() => void connect('github')}
		/>
	)
}
