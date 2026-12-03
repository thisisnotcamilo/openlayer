import { sessionSelectSchema } from '@openlayer/db/tables/sessions'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BasicIndex, BTreeIndex } from '@tanstack/db'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const sessionsCollectionBuilder = createBrowserElectricCollection({
	schema: sessionSelectSchema,
	routePath: '/sessions',
	collectionName: 'sessions',
	indexes: [
		{ field: (row) => row.task_id, name: 'task_id', indexType: BasicIndex },
		{ field: (row) => row.resource_owner_user_id, name: 'resource_owner_user_id', indexType: BasicIndex },
		{ field: (row) => row.last_activity_at, name: 'last_activity_at', indexType: BTreeIndex },
		{ field: (row) => row.updated_at, name: 'updated_at', indexType: BTreeIndex },
	],
})

export const createSessionsCollection = sessionsCollectionBuilder.create

export type SessionsCollection = ReturnType<typeof createSessionsCollection>

export const getSessionsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	sessionsCollectionBuilder.get(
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
