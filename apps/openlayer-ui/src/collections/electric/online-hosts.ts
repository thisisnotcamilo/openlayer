import { onlineHostSelectSchema } from '@openlayer/db/tables/online-hosts'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'

import { SYNC_ORIGIN } from '@/collections/config'
import { getOnlineHostKey } from '@/collections/online-host-key'
import { logger } from '@/lib/logger'

const onlineHostsCollectionBuilder = createBrowserElectricCollection({
	schema: onlineHostSelectSchema,
	routePath: '/hosts',
	routeVersion: 3,
	collectionName: 'onlineHosts',
	indexes: [{ field: (row) => row.host_id, name: 'host_id', indexType: BTreeIndex }],
	getKey: getOnlineHostKey,
})

export const createOnlineHostsCollection = onlineHostsCollectionBuilder.create

export const getOnlineHostsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	onlineHostsCollectionBuilder.get(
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
