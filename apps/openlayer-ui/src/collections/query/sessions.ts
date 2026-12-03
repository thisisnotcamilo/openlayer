import { sessionSelectSchema } from '@openlayer/db/tables/sessions'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BasicIndex, BTreeIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const querySessionsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'sessions',
	rowSchema: sessionSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.sessions,
	bigIntFields: [
		'created_at',
		'updated_at',
		'last_activity_at',
		'multiplayer_prompting_started_at',
		'multiplayer_prompting_expires_at',
	],
	indexes: [
		{ field: (row) => row.task_id, name: 'task_id', indexType: BasicIndex },
		{ field: (row) => row.resource_owner_user_id, name: 'resource_owner_user_id', indexType: BasicIndex },
		{ field: (row) => row.last_activity_at, name: 'last_activity_at', indexType: BTreeIndex },
		{ field: (row) => row.updated_at, name: 'updated_at', indexType: BTreeIndex },
	],
})

const createQuerySessionsCollection = querySessionsCollectionBuilder.create

export type QuerySessionsCollection = ReturnType<typeof createQuerySessionsCollection>

export const getQuerySessionsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	querySessionsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQuerySessionsCollection = (userId: string | null) => querySessionsCollectionBuilder.destroy(userId)
