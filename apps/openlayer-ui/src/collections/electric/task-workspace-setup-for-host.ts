import { taskWorkspaceSetupForHostSelectSchema } from '@openlayer/db/tables/task-workspace-setup-for-host'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const builder = createBrowserElectricCollection({
	schema: taskWorkspaceSetupForHostSelectSchema,
	routePath: '/task-workspace-setup-for-host',
	collectionName: 'workspaceSetup',
})
export const getTaskWorkspaceSetupForHostCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	builder.get(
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
