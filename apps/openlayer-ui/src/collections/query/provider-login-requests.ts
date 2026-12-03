import { providerLoginRequestSelectSchema } from '@openlayer/db/tables/provider-login-requests'
import { type CollectionHealthTracker, createBrowserQueryCollection } from '@openlayer/sync'
import type { QueryClient } from '@tanstack/query-core'

import { logger } from '@/lib/logger'
import type { OpenlayerApiClient } from '@/orpc/client'

const builder = createBrowserQueryCollection({
	collectionName: 'providerLoginRequests',
	rowSchema: providerLoginRequestSelectSchema,
	procedure: (client) => (client as OpenlayerApiClient).sync.v2.providerLoginRequests,
	bigIntFields: ['expires_at', 'created_at', 'updated_at'],
})
const createQueryProviderLoginRequestsCollection = builder.create
export type QueryProviderLoginRequestsCollection = ReturnType<typeof createQueryProviderLoginRequestsCollection>
export const getQueryProviderLoginRequestsCollection = (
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
export const destroyQueryProviderLoginRequestsCollection = builder.destroy
