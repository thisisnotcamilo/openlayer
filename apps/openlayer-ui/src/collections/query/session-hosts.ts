import { sessionHostSelectSchema } from '@openlayer/db/tables/online-hosts'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { getOnlineHostKey } from '@/collections/online-host-key'
import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const querySessionHostsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'sessionHosts',
	rowSchema: sessionHostSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.sessionHosts,
	bigIntFields: ['last_seen'],
	indexes: [{ field: (row) => row.host_id, name: 'host_id', indexType: BTreeIndex }],
	getKey: getOnlineHostKey,
})

const createQuerySessionHostsCollection = querySessionHostsCollectionBuilder.create

export type QuerySessionHostsCollection = ReturnType<typeof createQuerySessionHostsCollection>

export const getQuerySessionHostsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	querySessionHostsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQuerySessionHostsCollection = (userId: string | null) =>
	querySessionHostsCollectionBuilder.destroy(userId)
