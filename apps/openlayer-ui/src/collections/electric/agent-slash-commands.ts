import { agentSlashCommandsSelectSchema } from '@openlayer/db/tables/agent-slash-commands'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'
import { BTreeIndex } from '@tanstack/db'

import { getAgentSlashCommandsKey } from '@/collections/agent-slash-commands-key'
import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const agentSlashCommandsCollectionBuilder = createBrowserElectricCollection({
	schema: agentSlashCommandsSelectSchema,
	routePath: '/agent-slash-commands',
	routeVersion: 3,
	collectionName: 'agentSlashCommands',
	indexes: [{ field: (row) => row.host_id, name: 'host_id', indexType: BTreeIndex }],
	getKey: getAgentSlashCommandsKey,
})

export const getAgentSlashCommandsCollection = (
	userId: string | null,
	fetchClient: typeof fetch,
	isLoading: boolean,
	tracker: CollectionHealthTracker,
) =>
	agentSlashCommandsCollectionBuilder.get(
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
