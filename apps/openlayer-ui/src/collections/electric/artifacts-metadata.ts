import { artifactMetadataSelectSchema } from '@openlayer/db/tables/artifacts'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const artifactsMetadataCollectionBuilder = createBrowserElectricCollection({
	schema: artifactMetadataSelectSchema,
	routePath: '/artifacts/metadata',
	collectionName: 'artifactsMetadata',
	indexes: [{ field: (row) => row.last_updated_at, name: 'last_updated_at', indexType: BTreeIndex }],
})

const createArtifactsMetadataCollection = artifactsMetadataCollectionBuilder.create

export type ArtifactsMetadataCollection = ReturnType<typeof createArtifactsMetadataCollection>

export const getArtifactsMetadataCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	artifactsMetadataCollectionBuilder.get(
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
