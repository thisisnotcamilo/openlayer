import { useAuth } from '@openlayer/auth-client/react'
import { eq, useLiveQuery } from '@tanstack/react-db'
import { Settings, Users } from 'lucide-react'
import { useState } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { useTaskGrants } from '@/hooks/live-queries/useTaskGrants'
import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { useSetTaskOrgAccess } from '@/hooks/useSetTaskOrgAccess'

import { PermissionsDialog } from './PermissionsDialog'

export function TaskPermissionsActions({ taskId }: { taskId: string }) {
	const { user } = useAuth()
	const { tasksCollection } = useSync()
	const setTaskOrgAccess = useSetTaskOrgAccess()
	const [dialogOpen, setDialogOpen] = useState(false)

	const { data: taskRows } = useLiveQuery(
		(q) => q.from({ tasks: tasksCollection }).where(({ tasks }) => eq(tasks.id, taskId)),
		[tasksCollection, taskId],
	)
	const isOwner = Boolean(user?.id && taskRows?.[0]?.resource_owner_user_id === user.id)

	const { organizationAcl } = useTaskGrants(taskId)
	const orgAclId = organizationAcl?.id
	const orgHasEdit = organizationAcl?.permission_level === 'edit'

	useCommandPaletteAction({
		id: 'allow-org-edit-task',
		label: 'Allow organization members to edit this task',
		icon: Users,
		enabled: isOwner && !orgHasEdit,
		onSelect: () => setTaskOrgAccess({ taskId, permissionLevel: 'edit', existingAclId: orgAclId }),
	})

	useCommandPaletteAction({
		id: 'manage-task-permissions',
		label: 'Manage task permissions',
		icon: Settings,
		enabled: isOwner,
		onSelect: () => setDialogOpen(true),
	})

	if (!isOwner) return null

	return <PermissionsDialog taskId={taskId} isOpen={dialogOpen} onOpenChange={setDialogOpen} />
}
