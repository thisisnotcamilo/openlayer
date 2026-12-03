import { artifactSelectSchema } from '@openlayer/db/tables/artifacts'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const artifactsCollectionBuilder = createBrowserElectricCollection({
	schema: artifactSelectSchema,
	routePath: '/artifacts',
	collectionName: 'artifacts',
	indexes: [{ field: (row) => row.last_updated_at, name: 'last_updated_at', indexType: BTreeIndex }],
})

export const getArtifactsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	artifactsCollectionBuilder.get(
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
