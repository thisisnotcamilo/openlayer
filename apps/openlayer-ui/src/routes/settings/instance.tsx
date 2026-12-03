import { useAuth } from '@openlayer/auth-client/react'
import { Separator } from '@openlayer/ui/components/separator'
import { createFileRoute, Navigate } from '@tanstack/react-router'

import { IntegrationsSection } from '@/components/instance-settings/IntegrationsSection'
import { OptionalFeaturesSection } from '@/components/instance-settings/OptionalFeaturesSection'
import { TaskSharingSection } from '@/components/instance-settings/TaskSharingSection'
import { instanceSettingsSearchSchema } from '@/lib/instance-settings-search'

export const Route = createFileRoute('/settings/instance')({
	component: InstanceSettingsRoute,
	validateSearch: instanceSettingsSearchSchema,
})

function InstanceSettingsRoute() {
	const { isLoading, administers } = useAuth()
	if (isLoading) return null
	if (!administers) return <Navigate to="/settings/general" replace />
	return (
		<div className="space-y-8">
			<OptionalFeaturesSection />
			<Separator />
			<TaskSharingSection />
			<Separator />
			<IntegrationsSection />
		</div>
	)
}
