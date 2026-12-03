import { approvalSelectSchema } from '@openlayer/db/tables/approvals'
import { createElectricSyncErrorHandler } from '@openlayer/sync'
import { BasicIndex, createCollection } from '@tanstack/db'
import { electricCollectionOptions } from '@tanstack/electric-db-collection'

import { recordCredentialRejected } from '@/lib/credential-rejection'
import { logger } from '@/logger'

import { DEFAULT_BACKOFF_OPTIONS } from '../types'

export type ApprovalsCollection = ReturnType<typeof createApprovalsCollection>

export function createApprovalsCollection(syncOrigin: string, token: string) {
	logger.debug('Initializing approvals electric collection')
	const approvalsElectricCollection = createCollection(
		electricCollectionOptions({
			schema: approvalSelectSchema,
			shapeOptions: {
				url: `${syncOrigin}/v1/daemon/approvals`,
				subsetMethod: 'POST',
				headers: {
					'x-daemon-authorization': token,
				},
				onError: createElectricSyncErrorHandler({
					collectionName: 'approvals',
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
	logger.debug('Approvals electric collection initialized')

	return approvalsElectricCollection
}
