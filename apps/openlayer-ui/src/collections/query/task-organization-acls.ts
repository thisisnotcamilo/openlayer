import { taskOrganizationAclSelectSchema } from '@openlayer/db/tables/task-organization-acl'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const queryTaskOrganizationAclsCollectionBuilder = createBrowserQueryCollection({
	collectionName: 'taskOrganizationAcls',
	rowSchema: taskOrganizationAclSelectSchema,
	procedure: (apiClient) => (apiClient as OpenlayerApiClient).sync.v2.taskOrganizationAcls,
	bigIntFields: ['created_at'],
})

const createQueryTaskOrganizationAclsCollection = queryTaskOrganizationAclsCollectionBuilder.create

export type QueryTaskOrganizationAclsCollection = ReturnType<typeof createQueryTaskOrganizationAclsCollection>

export const getQueryTaskOrganizationAclsCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	queryTaskOrganizationAclsCollectionBuilder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})

export const destroyQueryTaskOrganizationAclsCollection = (userId: string | null) =>
	queryTaskOrganizationAclsCollectionBuilder.destroy(userId)
