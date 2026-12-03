import { Access, hasAccess, taskAccess } from '@openlayer/db/authz'
import { useMemo } from 'react'

import { useTaskGrants } from '@/hooks/live-queries/useTaskGrants'

interface TaskLike {
	id: string
	resource_owner_user_id: string
}

export function useTaskPermissions(task: TaskLike | undefined, userId: string | undefined) {
	const { organizationAcl, userAcls } = useTaskGrants(userId ? task?.id : undefined)

	return useMemo(() => {
		const userGrant = userAcls?.find((acl) => acl.subject_user_id === userId)?.permission_level
		const teamGrant = organizationAcl?.permission_level
		const access = task && userId ? taskAccess(userId, task, [userGrant, teamGrant]) : Access.none
		return {
			isOwner: access === Access.owner,
			canEditTask: hasAccess(access, Access.prompt),
			canCreateSession: hasAccess(access, Access.prompt),
			canComment: hasAccess(access, Access.comment),
			canResolveAnyThread: hasAccess(access, Access.prompt),
			access,
		}
	}, [task?.id, task?.resource_owner_user_id, userId, organizationAcl, userAcls])
}
