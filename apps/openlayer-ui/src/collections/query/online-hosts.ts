import { onlineHostSelectSchema } from '@openlayer/db/tables/online-hosts'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { getOnlineHostKey } from '@/collections/online-host-key'
import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryOnlineHostsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'onlineHosts',
	rowSchema: onlineHostSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.onlineHosts,
	bigIntFields: ['last_seen'],
	indexes: [{ field: (row) => row.host_id, name: 'host_id', indexType: BTreeIndex }],
	getKey: getOnlineHostKey,
})

export const createQueryOnlineHostsCollection = queryOnlineHostsCollectionBuilder.create

export type QueryOnlineHostsCollection = ReturnType<typeof createQueryOnlineHostsCollection>

export const getQueryOnlineHostsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryOnlineHostsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryOnlineHostsCollection = (userId: string | null) =>
	queryOnlineHostsCollectionBuilder.destroy(userId)
