import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import type { QueryClient } from '@tanstack/query-core'

import { syncedTaskUserSettingsRowSchema } from '@/collections/task-row-mapping'
import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryTaskUserSettingsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'taskUserSettings',
	rowSchema: syncedTaskUserSettingsRowSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.taskUserSettings,
	bigIntFields: ['created_at', 'updated_at', 'workspace_materialized_at'],
})

const createQueryTaskUserSettingsCollection = queryTaskUserSettingsCollectionBuilder.create

export type QueryTaskUserSettingsCollection = ReturnType<typeof createQueryTaskUserSettingsCollection>

export const getQueryTaskUserSettingsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryTaskUserSettingsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryTaskUserSettingsCollection = (userId: string | null) =>
	queryTaskUserSettingsCollectionBuilder.destroy(userId)
