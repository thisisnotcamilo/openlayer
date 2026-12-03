import { queuedMessageSelectSchema } from '@openlayer/db/tables/queued-messages'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BasicIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryQueuedMessagesCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'queuedMessages',
	rowSchema: queuedMessageSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.queuedMessages,
	bigIntFields: ['created_at', 'updated_at'],
	indexes: [{ field: (row) => row.session_id, name: 'session_id', indexType: BasicIndex }],
})

const createQueryQueuedMessagesCollection = queryQueuedMessagesCollectionBuilder.create

export type QueryQueuedMessagesCollection = ReturnType<typeof createQueryQueuedMessagesCollection>

export const getQueryQueuedMessagesCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryQueuedMessagesCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryQueuedMessagesCollection = (userId: string | null) =>
	queryQueuedMessagesCollectionBuilder.destroy(userId)
