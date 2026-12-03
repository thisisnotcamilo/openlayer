import { eq, useLiveQuery } from '@tanstack/react-db'

import { useSync } from '@/components/providers/SyncProvider'

/** The synced organization grant and user grants on a task; both stay undefined until loaded or without a task. */
export function useTaskGrants(taskId: string | null | undefined) {
	const { taskOrganizationAclsCollection, taskUserAclsCollection } = useSync()

	const { data: organizationAcls } = useLiveQuery(
		(q) =>
			taskId
				? q.from({ acls: taskOrganizationAclsCollection }).where(({ acls }) => eq(acls.task_id, taskId))
				: undefined,
		[taskOrganizationAclsCollection, taskId],
	)
	const { data: userAcls } = useLiveQuery(
		(q) =>
			taskId ? q.from({ acls: taskUserAclsCollection }).where(({ acls }) => eq(acls.task_id, taskId)) : undefined,
		[taskUserAclsCollection, taskId],
	)

	return { organizationAcl: organizationAcls?.[0], userAcls }
}
