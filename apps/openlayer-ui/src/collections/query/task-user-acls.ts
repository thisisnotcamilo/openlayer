import { taskUserAclSelectSchema } from '@openlayer/db/tables/task-user-acl'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryTaskUserAclsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'taskUserAcls',
	rowSchema: taskUserAclSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.taskUserAcls,
	bigIntFields: ['created_at'],
})

const createQueryTaskUserAclsCollection = queryTaskUserAclsCollectionBuilder.create

export type QueryTaskUserAclsCollection = ReturnType<typeof createQueryTaskUserAclsCollection>

export const getQueryTaskUserAclsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryTaskUserAclsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryTaskUserAclsCollection = (userId: string | null) =>
	queryTaskUserAclsCollectionBuilder.destroy(userId)
