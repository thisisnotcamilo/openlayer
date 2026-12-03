import { providerLoginRequestSelectSchema } from '@openlayer/db/tables/provider-login-requests'
import { createElectricCollection } from '@openlayer/sync'

import { recordCredentialRejected } from '@/lib/credential-rejection'
import { logger } from '@/logger'

export type ProviderLoginRequestsCollection = ReturnType<typeof createProviderLoginRequestsCollection>
export function createProviderLoginRequestsCollection(syncOrigin: string, token: string) {
	return createElectricCollection({
		schema: providerLoginRequestSelectSchema,
		collectionName: 'providerLoginRequests',
		syncOrigin,
		syncVersion: 2,
		routePath: '/daemon/provider-login-requests',
		headers: { 'x-daemon-authorization': token },
		shouldRetryOnFailure: true,
		logger,
		onCredentialRejected: recordCredentialRejected,
		getKey: (item) => item.id,
	})
}
