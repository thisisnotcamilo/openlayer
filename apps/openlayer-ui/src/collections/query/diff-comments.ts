import { diffCommentSelectSchema } from '@openlayer/db/tables/diff-comments'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryDiffCommentsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'diffComments',
	rowSchema: diffCommentSelectSchema,
	procedure: (apiClient) => {
		const client = apiClient as OpenlayerApiClient
		return client.sync.v2.diffComments
	},
	bigIntFields: ['created_at', 'updated_at'],
})

export const createQueryDiffCommentsCollection = queryDiffCommentsCollectionBuilder.create
export type QueryDiffCommentsCollection = ReturnType<typeof createQueryDiffCommentsCollection>

export const getQueryDiffCommentsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryDiffCommentsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryDiffCommentsCollection = (userId: string | null) =>
	queryDiffCommentsCollectionBuilder.destroy(userId)
