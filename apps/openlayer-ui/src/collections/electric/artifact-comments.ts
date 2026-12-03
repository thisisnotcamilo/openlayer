import { artifactCommentSelectSchema } from '@openlayer/db/tables/artifact-comments'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const artifactCommentsCollectionBuilder = createBrowserElectricCollection({
	schema: artifactCommentSelectSchema,
	routePath: '/artifact-comments',
	collectionName: 'artifactComments',
})

const createArtifactCommentsCollection = artifactCommentsCollectionBuilder.create

export type ArtifactCommentsCollection = ReturnType<typeof createArtifactCommentsCollection>

export const getArtifactCommentsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	artifactCommentsCollectionBuilder.get(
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
