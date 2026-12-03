import { useAuth } from '@openlayer/auth-client/react'
import { createFileRoute, Navigate, useNavigate } from '@tanstack/react-router'
import z from 'zod/v4'

import { UsersSettings } from '@/components/administration/UsersSettings'

const UsersSettingsSearchSchema = z.object({ userId: z.string().optional() })

export const Route = createFileRoute('/settings/users')({
	component: UsersSettingsRoute,
	validateSearch: UsersSettingsSearchSchema,
})

function UsersSettingsRoute() {
	const { isLoading, administers } = useAuth()
	const { userId } = Route.useSearch()
	const navigate = useNavigate()
	if (isLoading) return null
	if (!administers) return <Navigate to="/settings/general" replace />
	return (
		<UsersSettings
			selectedUserId={userId}
			onSelectedUserIdChange={(nextUserId) =>
				navigate({ to: '/settings/users', search: nextUserId ? { userId: nextUserId } : {}, replace: true })
			}
		/>
	)
}
