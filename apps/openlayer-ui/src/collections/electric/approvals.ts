import { approvalSelectSchema } from '@openlayer/db/tables/approvals'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BasicIndex } from '@tanstack/db'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const approvalsCollectionBuilder = createBrowserElectricCollection({
	schema: approvalSelectSchema,
	routePath: '/approvals',
	collectionName: 'approvals',
	indexes: [
		{ field: (row) => row.session_id, name: 'session_id', indexType: BasicIndex },
		{ field: (row) => row.task_id, name: 'task_id', indexType: BasicIndex },
	],
})

const createApprovalsCollection = approvalsCollectionBuilder.create

export type ApprovalsCollection = ReturnType<typeof createApprovalsCollection>

export const getApprovalsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	approvalsCollectionBuilder.get(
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
