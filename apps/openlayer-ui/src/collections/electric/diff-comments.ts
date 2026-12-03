import { diffCommentSelectSchema } from '@openlayer/db/tables/diff-comments'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const diffCommentsCollectionBuilder = createBrowserElectricCollection({
	schema: diffCommentSelectSchema,
	routePath: '/diff-comments',
	collectionName: 'diffComments',
})

export const createDiffCommentsCollection = diffCommentsCollectionBuilder.create
export type DiffCommentsCollection = ReturnType<typeof createDiffCommentsCollection>

export const getDiffCommentsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	diffCommentsCollectionBuilder.get(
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
