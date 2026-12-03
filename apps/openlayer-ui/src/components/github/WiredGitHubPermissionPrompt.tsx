import { useAuth } from '@openlayer/auth-client/react'
import type { FC } from 'react'

import { INSTANCE_SETTINGS_PATH, useOpenInstanceSettings } from '@/hooks/useOpenInstanceSettings'

import { GitHubPermissionPrompt } from './GitHubPermissionPrompt'

export const WiredGitHubPermissionPrompt: FC = () => {
	const { administers } = useAuth()
	const openSettings = useOpenInstanceSettings()
	return (
		<GitHubPermissionPrompt
			isAdmin={administers}
			settingsUrl={INSTANCE_SETTINGS_PATH}
			onOpenExternal={openSettings}
		/>
	)
}
