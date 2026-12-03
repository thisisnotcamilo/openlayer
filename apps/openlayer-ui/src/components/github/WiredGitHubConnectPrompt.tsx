import type { FC } from 'react'

import { useConnectIntegrationAction } from '@/hooks/useConnectIntegrationAction'
import { INSTANCE_SETTINGS_PATH, useOpenInstanceSettings } from '@/hooks/useOpenInstanceSettings'

import { type GitHubConnectReason, GitHubConnectPrompt } from './GitHubConnectPrompt'

export const WiredGitHubConnectPrompt: FC<{
	reason: GitHubConnectReason
	isAdmin: boolean
	repositories?: readonly string[]
}> = ({ reason, isAdmin, repositories }) => {
	const connect = useConnectIntegrationAction()
	const openSettings = useOpenInstanceSettings()
	const onAction = reason === 'repositories_without_app' ? () => openSettings() : () => void connect('github')
	return (
		<GitHubConnectPrompt
			reason={reason}
			isAdmin={isAdmin}
			settingsUrl={INSTANCE_SETTINGS_PATH}
			repositories={repositories}
			onOpenExternal={openSettings}
			onAction={onAction}
		/>
	)
}
