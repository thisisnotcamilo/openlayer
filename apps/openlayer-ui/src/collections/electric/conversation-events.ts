import { conversationEventSelectSchema } from '@openlayer/db/tables/conversation-events'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BasicIndex } from '@tanstack/db'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const conversationEventsCollectionBuilder = createBrowserElectricCollection({
	schema: conversationEventSelectSchema,
	routePath: '/events',
	collectionName: 'conversationEvents',
	indexes: [
		{ field: (row) => row.session_id, name: 'session_id', indexType: BasicIndex },
		{ field: (row) => row.task_id, name: 'task_id', indexType: BasicIndex },
	],
})

const createConversationEventsCollection = conversationEventsCollectionBuilder.create

type ConversationEventsCollection = ReturnType<typeof createConversationEventsCollection>
export type EventsCollection = ConversationEventsCollection

const getConversationEventsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	conversationEventsCollectionBuilder.get(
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

export const getEventsCollection = getConversationEventsCollection
