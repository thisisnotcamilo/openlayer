import { useCallback } from 'react'
import { toast } from 'sonner'

import { useSharingActions } from '@/hooks/useSharingActions'

export function useSetTaskOrgAccess() {
	const { updateOrgSharing } = useSharingActions()

	return useCallback(
		({
			taskId,
			permissionLevel,
			existingAclId,
		}: {
			taskId: string
			permissionLevel: 'read' | 'edit' | null
			existingAclId: string | undefined
		}) => {
			updateOrgSharing({ taskId, permissionLevel, existingAclId })
				.isPersisted.promise.then(() => {
					toast.success(
						permissionLevel === null
							? 'Organization access removed'
							: `Organization access set to ${permissionLevel}`,
					)
				})
				.catch(() => {
					toast.error('Could not update organization access. The change was undone.')
				})
		},
		[updateOrgSharing],
	)
}
