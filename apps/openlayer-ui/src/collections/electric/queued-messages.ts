import { queuedMessageSelectSchema } from '@openlayer/db/tables/queued-messages'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BasicIndex, BTreeIndex } from '@tanstack/db'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const queuedMessagesCollectionBuilder = createBrowserElectricCollection({
	schema: queuedMessageSelectSchema,
	routePath: '/queued-messages',
	collectionName: 'queuedMessages',
	indexes: [
		{ field: (row) => row.session_id, name: 'session_id', indexType: BasicIndex },
		{ field: (row) => row.created_at, name: 'created_at', indexType: BTreeIndex },
	],
})

const createQueuedMessagesCollection = queuedMessagesCollectionBuilder.create

export type QueuedMessagesCollection = ReturnType<typeof createQueuedMessagesCollection>

export const getQueuedMessagesCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	queuedMessagesCollectionBuilder.get(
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
