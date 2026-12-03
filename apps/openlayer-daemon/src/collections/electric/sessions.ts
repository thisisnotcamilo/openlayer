import { sessionSelectSchema } from '@openlayer/db/tables/sessions'
import { createElectricSyncErrorHandler } from '@openlayer/sync'
import { BasicIndex, createCollection } from '@tanstack/db'
import { electricCollectionOptions } from '@tanstack/electric-db-collection'

import { recordCredentialRejected } from '@/lib/credential-rejection'
import { logger } from '@/logger'

import { DEFAULT_BACKOFF_OPTIONS } from '../types'

export type SessionsCollection = ReturnType<typeof createSessionsCollection>

export function createSessionsCollection(syncOrigin: string, token: string, hostId: string) {
	logger.debug('Initializing sessions electric collection')
	const sessionsElectricCollection = createCollection(
		electricCollectionOptions({
			schema: sessionSelectSchema,
			shapeOptions: {
				url: `${syncOrigin}/v1/sessions/${hostId}`,
				subsetMethod: 'POST',
				headers: {
					'x-daemon-authorization': token,
				},
				onError: createElectricSyncErrorHandler({
					collectionName: 'sessions',
					shouldRetryOnFailure: true,
					logger,
					onCredentialRejected: recordCredentialRejected,
				}),
				backoffOptions: DEFAULT_BACKOFF_OPTIONS,
			},
			autoIndex: 'eager',
			defaultIndexType: BasicIndex,
			getKey: (item) => item.id,
			syncMode: 'on-demand',
		}),
	)
	logger.debug('Sessions electric collection initialized')

	return sessionsElectricCollection
}
