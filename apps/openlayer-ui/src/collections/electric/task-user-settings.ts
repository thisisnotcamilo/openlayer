import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'

import { SYNC_ORIGIN } from '@/collections/config'
import { TASK_COLUMN_MAPPER, taskUserSettingsRowSchema } from '@/collections/task-row-mapping'
import { logger } from '@/lib/logger'

const taskUserSettingsCollectionBuilder = createBrowserElectricCollection({
	schema: taskUserSettingsRowSchema,
	columnMapper: TASK_COLUMN_MAPPER,
	routePath: '/task-user-settings',
	collectionName: 'taskUserSettings',
})

const createTaskUserSettingsCollection = taskUserSettingsCollectionBuilder.create

export type TaskUserSettingsCollection = ReturnType<typeof createTaskUserSettingsCollection>

export const getTaskUserSettingsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	taskUserSettingsCollectionBuilder.get(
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
