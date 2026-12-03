import { taskWorkspaceSetupForHostSelectSchema } from '@openlayer/db/tables/task-workspace-setup-for-host'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const builder = createBrowserQueryCollection({
	collectionName: 'workspaceSetup',
	rowSchema: taskWorkspaceSetupForHostSelectSchema,
	procedure: (client) => (client as OpenlayerApiClient).sync.v2.taskWorkspaceSetupForHost,
	bigIntFields: ['created_at', 'updated_at'],
})
const createQueryTaskWorkspaceSetupForHostCollection = builder.create
export type QueryTaskWorkspaceSetupForHostCollection = ReturnType<typeof createQueryTaskWorkspaceSetupForHostCollection>
export const getQueryTaskWorkspaceSetupForHostCollection = (
	userId: string | null,
	apiClient: OpenlayerApiClient,
	tracker: CollectionHealthTracker,
	queryClient: QueryClient,
) =>
	builder.get(userId, {
		apiClient,
		tracker,
		queryClient,
		logger,
	})
export const destroyQueryTaskWorkspaceSetupForHostCollection = builder.destroy
