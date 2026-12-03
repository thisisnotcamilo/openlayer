import { taskWorkspaceSetupForHostSelectSchema } from '@openlayer/db/tables/task-workspace-setup-for-host'
import { createElectricCollection } from '@openlayer/sync'

import { recordCredentialRejected } from '@/lib/credential-rejection'
import { logger } from '@/logger'

export type WorkspaceSetupCollection = ReturnType<typeof createWorkspaceSetupCollection>
export function createWorkspaceSetupCollection(syncOrigin: string, token: string) {
	return createElectricCollection({
		schema: taskWorkspaceSetupForHostSelectSchema,
		collectionName: 'workspaceSetup',
		syncOrigin,
		syncVersion: 2,
		routePath: '/daemon/workspace-setup',
		headers: { 'x-daemon-authorization': token },
		shouldRetryOnFailure: true,
		logger,
		onCredentialRejected: recordCredentialRejected,
		getKey: (item) => item.id,
	})
}

export async function awaitWorkspaceSetupCollectionReady(collection: WorkspaceSetupCollection): Promise<void> {
	collection.subscribeChanges(() => {}, { includeInitialState: true })
	await new Promise<void>((resolve) => collection.onFirstReady(resolve))
	logger.debug({ count: collection.toArray.length }, 'Workspace setup collection ready')
}
