import { createFileRoute } from '@tanstack/react-router'

import { AgentSettingsSection } from '@/components/settings/AgentSettingsSection'
import { useRedirectHiddenSettingsSectionOnMount } from '@/components/settings/settings-sections'

export const Route = createFileRoute('/settings/agent')({
	component: AgentSettingsRoute,
})

function AgentSettingsRoute() {
	useRedirectHiddenSettingsSectionOnMount('agent')
	return <AgentSettingsSection />
}
