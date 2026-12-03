import { artifactSelectSchema } from '@openlayer/db/tables/artifacts'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryArtifactsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'artifacts',
	rowSchema: artifactSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.artifacts,
	bigIntFields: ['created_at', 'last_updated_at', 'file_size_bytes'],
	indexes: [{ field: (row) => row.last_updated_at, name: 'last_updated_at', indexType: BTreeIndex }],
})

const createQueryArtifactsCollection = queryArtifactsCollectionBuilder.create

export type QueryArtifactsCollection = ReturnType<typeof createQueryArtifactsCollection>

export const getQueryArtifactsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryArtifactsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryArtifactsCollection = (userId: string | null) =>
	queryArtifactsCollectionBuilder.destroy(userId)
