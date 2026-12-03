import { approvalSelectSchema } from '@openlayer/db/tables/approvals'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import { BasicIndex } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryApprovalsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'approvals',
	rowSchema: approvalSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.approvals,
	bigIntFields: ['created_at', 'updated_at', 'responded_at'],
	indexes: [
		{ field: (row) => row.session_id, name: 'session_id', indexType: BasicIndex },
		{ field: (row) => row.task_id, name: 'task_id', indexType: BasicIndex },
	],
})

const createQueryApprovalsCollection = queryApprovalsCollectionBuilder.create

export type QueryApprovalsCollection = ReturnType<typeof createQueryApprovalsCollection>

export const getQueryApprovalsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryApprovalsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryApprovalsCollection = (userId: string | null) =>
	queryApprovalsCollectionBuilder.destroy(userId)
