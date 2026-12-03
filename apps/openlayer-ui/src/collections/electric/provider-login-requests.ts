import { providerLoginRequestSelectSchema } from '@openlayer/db/tables/provider-login-requests'
import { type CollectionHealthTracker, createBrowserElectricCollection } from '@openlayer/sync'

import { SYNC_ORIGIN } from '@/collections/config'
import { logger } from '@/lib/logger'

const builder = createBrowserElectricCollection({
	schema: providerLoginRequestSelectSchema,
	routePath: '/provider-login-requests',
	collectionName: 'providerLoginRequests',
})
export const getProviderLoginRequestsCollection = (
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
