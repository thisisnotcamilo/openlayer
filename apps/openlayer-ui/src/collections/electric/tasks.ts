import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'

import { SYNC_ORIGIN } from '@/collections/config'
import { decodeTaskRow, TASK_COLUMN_MAPPER, taskRowSchema } from '@/collections/task-row-mapping'
import { logger } from '@/lib/logger'

const tasksCollectionBuilder = createBrowserElectricCollection({
	schema: taskRowSchema,
	columnMapper: TASK_COLUMN_MAPPER,
	transformer: decodeTaskRow,
	routePath: '/tasks',
	collectionName: 'tasks',
	indexes: [{ field: (row) => row.updated_at, name: 'updated_at', indexType: BTreeIndex }],
})

const createTasksCollection = tasksCollectionBuilder.create

export type TasksCollection = ReturnType<typeof createTasksCollection>

export const getTasksCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	tasksCollectionBuilder.get(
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
