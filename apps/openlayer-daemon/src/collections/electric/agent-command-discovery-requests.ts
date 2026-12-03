import { agentCommandDiscoveryRequestSelectSchema } from '@openlayer/db/tables/agent-command-discovery-requests'
import { createElectricCollection } from '@openlayer/sync'

import { recordCredentialRejected } from '@/lib/credential-rejection'
import { logger } from '@/logger'
export function createAgentCommandDiscoveryRequestsCollection(syncOrigin: string, token: string) {
	return createElectricCollection({
		schema: agentCommandDiscoveryRequestSelectSchema,
		collectionName: 'agentCommandDiscoveryRequests',
		syncOrigin,
		syncVersion: 2,
		routePath: '/daemon/agent-command-discovery-requests',
		headers: { 'x-daemon-authorization': token },
		shouldRetryOnFailure: true,
		logger,
		onCredentialRejected: recordCredentialRejected,
		getKey: (item) => JSON.stringify([item.user_id, item.agent]),
	})
}
