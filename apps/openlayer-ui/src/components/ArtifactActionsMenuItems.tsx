import { useCopyToClipboard } from '@uidotdev/usehooks'
import type { ComponentType, FC } from 'react'
import { useCallback } from 'react'
import { toast } from 'sonner'

import type { ArtifactSharingDialogSource } from '@/hooks/stores/artifactSharingDialogStore'
import { type UseArtifactActionsProps, useArtifactActions } from '@/hooks/useArtifactActions'
import { useArtifactSharingDialog } from '@/hooks/useArtifactSharingDialog'

interface ArtifactActionsMenuItemsProps extends UseArtifactActionsProps {
	MenuItem: ComponentType<{ onClick: () => void; children: React.ReactNode }>
	MenuItemDestructive?: ComponentType<{ onClick: () => void; children: React.ReactNode }>
	Separator: ComponentType
	content?: string
	onDelete?: () => void
	canDelete?: boolean
	sharingSource: ArtifactSharingDialogSource
}

export const ArtifactActionsMenuItems: FC<ArtifactActionsMenuItemsProps> = ({
	artifactId,
	taskId,
	filePath,
	MenuItem,
	MenuItemDestructive,
	Separator,
	content,
	onDelete,
	canDelete,
	sharingSource,
}) => {
	const { handleOpenInEditor, handleCopyPath, handleCopyRelativePath, hasArtifactActions, hasFileActions } =
		useArtifactActions({ artifactId, taskId, filePath })

	const [, copyToClipboard] = useCopyToClipboard()
	const { openSharingDialog } = useArtifactSharingDialog()

	const handleCopyContents = useCallback(() => {
		if (!content) return
		void copyToClipboard(content)
		toast.success('Contents copied to clipboard', { duration: 3000, closeButton: true })
	}, [content, copyToClipboard])

	return (
		<>
			{content && (
				<>
					<MenuItem onClick={handleCopyContents}>Copy contents</MenuItem>
					{(hasArtifactActions || hasFileActions) && <Separator />}
				</>
			)}
			{artifactId ? (
				<MenuItem onClick={() => openSharingDialog({ artifactId, source: sharingSource })}>
					Share artifact
				</MenuItem>
			) : null}
			{hasFileActions && (
				<>
					{artifactId && <Separator />}
					<MenuItem onClick={handleOpenInEditor}>Open in editor</MenuItem>
					<MenuItem onClick={handleCopyPath}>Copy path</MenuItem>
					<MenuItem onClick={handleCopyRelativePath}>Copy relative path</MenuItem>
				</>
			)}
			{onDelete && canDelete && MenuItemDestructive && (
				<>
					<Separator />
					<MenuItemDestructive onClick={onDelete}>Delete artifact</MenuItemDestructive>
				</>
			)}
		</>
	)
}
