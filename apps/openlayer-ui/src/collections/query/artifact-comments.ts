import { artifactCommentSelectSchema } from '@openlayer/db/tables/artifact-comments'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryArtifactCommentsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'artifactComments',
	rowSchema: artifactCommentSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.artifactComments,
	bigIntFields: ['created_at', 'updated_at'],
})

const createQueryArtifactCommentsCollection = queryArtifactCommentsCollectionBuilder.create

export type QueryArtifactCommentsCollection = ReturnType<typeof createQueryArtifactCommentsCollection>

export const getQueryArtifactCommentsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryArtifactCommentsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryArtifactCommentsCollection = (userId: string | null) =>
	queryArtifactCommentsCollectionBuilder.destroy(userId)
