import type { FC } from 'react'

import { useOpenInstanceSettings } from '@/hooks/useOpenInstanceSettings'

import { GitHubRepositoriesWithoutAppNote } from './GitHubRepositoriesWithoutAppNote'

export const WiredGitHubRepositoriesWithoutAppNote: FC<{ repositories: readonly string[]; isAdmin: boolean }> = ({
	repositories,
	isAdmin,
}) => {
	const openSettings = useOpenInstanceSettings()
	return (
		<GitHubRepositoriesWithoutAppNote
			repositories={repositories}
			isAdmin={isAdmin}
			onOpenSettings={() => openSettings()}
		/>
	)
}
