import { taskOrganizationAclSelectSchema } from '@openlayer/db/tables/task-organization-acl'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const taskOrganizationAclsCollectionBuilder = createBrowserElectricCollection({
	schema: taskOrganizationAclSelectSchema,
	routePath: '/task-organization-acls',
	collectionName: 'taskOrganizationAcls',
})

const createTaskOrganizationAclsCollection = taskOrganizationAclsCollectionBuilder.create

export type TaskOrganizationAclsCollection = ReturnType<typeof createTaskOrganizationAclsCollection>

export const getTaskOrganizationAclsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	taskOrganizationAclsCollectionBuilder.get(
		userId,
		{
			syncOrigin: SYNC_ORIGIN,
			fetchClient,
			shouldRetryOnFailure: !isLoading,
			tracker,
			logger,
		},
		isLoading,
	)
