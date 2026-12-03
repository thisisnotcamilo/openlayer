import { taskUserAclSelectSchema } from '@openlayer/db/tables/task-user-acl'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const taskUserAclsCollectionBuilder = createBrowserElectricCollection({
	schema: taskUserAclSelectSchema,
	routePath: '/task-user-acls',
	collectionName: 'taskUserAcls',
})

const createTaskUserAclsCollection = taskUserAclsCollectionBuilder.create

export type TaskUserAclsCollection = ReturnType<typeof createTaskUserAclsCollection>

export const getTaskUserAclsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	taskUserAclsCollectionBuilder.get(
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
