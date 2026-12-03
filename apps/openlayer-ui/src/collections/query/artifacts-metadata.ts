import { artifactMetadataSelectSchema } from '@openlayer/db/tables/artifacts'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const ARTIFACTS_METADATA_PAGE_SIZE = 10_000

const queryArtifactsMetadataCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'artifactsMetadata',
	rowSchema: artifactMetadataSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.artifactsMetadata,
	bigIntFields: ['created_at', 'last_updated_at', 'file_size_bytes'],
	indexes: [{ field: (row) => row.last_updated_at, name: 'last_updated_at', indexType: BTreeIndex }],
	pagination: {
		pageSize: ARTIFACTS_METADATA_PAGE_SIZE,
		stableSorts: [{ field: ['id'], direction: 'asc', nulls: 'last' }],
	},
})

const createQueryArtifactsMetadataCollection = queryArtifactsMetadataCollectionBuilder.create

export type QueryArtifactsMetadataCollection = ReturnType<typeof createQueryArtifactsMetadataCollection>

export const getQueryArtifactsMetadataCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryArtifactsMetadataCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryArtifactsMetadataCollection = (userId: string | null) =>
	queryArtifactsMetadataCollectionBuilder.destroy(userId)
