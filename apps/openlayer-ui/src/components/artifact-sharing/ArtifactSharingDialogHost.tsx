import { effectivePublicPermission } from '@openlayer/db/artifact-public-permission'
import type { ArtifactPublicPermission } from '@openlayer/db/artifact-public-permission'
import { eq, useLiveQuery } from '@tanstack/react-db'
import { toast } from 'sonner'

import { useSync } from '@/components/providers/SyncProvider'
import { useArtifactSharingDialogStore } from '@/hooks/stores/artifactSharingDialogStore'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useArtifactPublicPermissionMutation } from '@/hooks/useArtifactPublicPermissionMutation'
import { useTaskPermissions } from '@/hooks/useTaskPermissions'
import { useUserInfo } from '@/hooks/useUserInfo'
import { copyAsyncTextToClipboard } from '@/lib/clipboard'
import { getArtifactSharingUrl } from '@/utils/artifact-links'

import { ArtifactSharingDialog } from './ArtifactSharingDialog'

const toastOptions = { duration: 3000, closeButton: true } as const

export function ArtifactSharingDialogHost() {
	const target = useArtifactSharingDialogStore((state) => state.target)
	const open = useArtifactSharingDialogStore((state) => state.open)
	const setOpen = useArtifactSharingDialogStore((state) => state.setOpen)
	const { artifactsMetadataCollection, tasksCollection } = useSync()
	const { userId } = useUserInfo()
	const publicSharingEnabled = useSettingsStore((state) => state.orgSettings.enableCreatingPubliclyShareableLinks)
	const permissionMutation = useArtifactPublicPermissionMutation()

	const { data: artifactRows } = useLiveQuery(
		(query) => {
			if (!target) return undefined
			return query
				.from({ artifact: artifactsMetadataCollection })
				.where(({ artifact }) => eq(artifact.id, target.artifactId))
		},
		[artifactsMetadataCollection, target?.artifactId],
	)
	const artifact = artifactRows?.[0]
	const taskId = artifact?.task_id
	const { data: taskRows } = useLiveQuery(
		(query) => {
			if (!taskId) return undefined
			return query.from({ task: tasksCollection }).where(({ task }) => eq(task.id, taskId))
		},
		[tasksCollection, taskId],
	)
	const task = taskRows?.[0]
	const taskPermissions = useTaskPermissions(task, userId ?? undefined)

	if (!target || !artifact) return null

	const permission = effectivePublicPermission(artifact, { publicLinksAllowed: publicSharingEnabled })
	const canCopy = permission === 'off' ? taskId !== null && taskId !== undefined : artifact.share_key !== null

	const handlePermissionChange = (nextPermission: ArtifactPublicPermission) => {
		if (nextPermission === permission || permissionMutation.isPending) return
		permissionMutation.mutate(
			{ artifactId: artifact.id, permission: nextPermission },
			{
				onError: () => {
					toast.error('Could not change public access. Your previous setting was restored.', toastOptions)
				},
			},
		)
	}

	const handleCopyLink = async () => {
		if (!taskId) return
		const url = getArtifactSharingUrl(taskId, artifact.id, permission, artifact.share_key)
		if (!url) return
		try {
			await copyAsyncTextToClipboard(Promise.resolve(url))
			toast.success('Link copied', toastOptions)
		} catch {
			toast.error('Could not copy link. Copy it again.', toastOptions)
		}
	}

	return (
		<ArtifactSharingDialog
			open={open}
			fileName={artifact.file_name}
			permission={permission}
			canEditPermission={taskPermissions.canEditTask}
			publicSharingEnabled={publicSharingEnabled}
			isPending={permissionMutation.isPending}
			canCopy={canCopy}
			onOpenChange={setOpen}
			onPermissionChange={handlePermissionChange}
			onCopyLink={() => void handleCopyLink()}
		/>
	)
}
