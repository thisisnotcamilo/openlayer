import { conversationEventSelectSchema } from '@openlayer/db/tables/conversation-events'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BasicIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryConversationEventsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'conversationEvents',
	rowSchema: conversationEventSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.conversationEvents,
	bigIntFields: ['created_at', 'updated_at'],
	indexes: [
		{ field: (row) => row.session_id, name: 'session_id', indexType: BasicIndex },
		{ field: (row) => row.task_id, name: 'task_id', indexType: BasicIndex },
	],
})

const createQueryConversationEventsCollection = queryConversationEventsCollectionBuilder.create

type QueryConversationEventsCollection = ReturnType<typeof createQueryConversationEventsCollection>
export type QueryEventsCollection = QueryConversationEventsCollection

const getQueryConversationEventsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryConversationEventsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

const destroyQueryConversationEventsCollection = (userId: string | null) =>
	queryConversationEventsCollectionBuilder.destroy(userId)

export const getQueryEventsCollection = getQueryConversationEventsCollection
export const destroyQueryEventsCollection = destroyQueryConversationEventsCollection
