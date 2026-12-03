import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { syncedTaskRowSchema } from '@/collections/task-row-mapping'
import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryTasksCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'tasks',
	rowSchema: syncedTaskRowSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.tasks,
	bigIntFields: ['created_at', 'updated_at'],
	indexes: [{ field: (row) => row.updated_at, name: 'updated_at', indexType: BTreeIndex }],
})

const createQueryTasksCollection = queryTasksCollectionBuilder.create

export type QueryTasksCollection = ReturnType<typeof createQueryTasksCollection>

export const getQueryTasksCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryTasksCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryTasksCollection = (userId: string | null) => queryTasksCollectionBuilder.destroy(userId)
