import { publicArtifactSelectSchema } from '@openlayer/db/tables/artifacts'
import { DEFAULT_BACKOFF_OPTIONS, ELECTRIC_ROW_PARSER } from '@openlayer/sync'
import { BasicIndex } from '@tanstack/db'
import { electricCollectionOptions } from '@tanstack/electric-db-collection'
import { createCollection } from '@tanstack/react-db'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { useRef, useState } from 'react'

import { SYNC_ORIGIN } from '@/collections/config'
import { useMountEffect } from '@/hooks/useMountEffect'
import { logger } from '@/lib/logger'

const ElectricFetchError = Schema.Struct({
	name: Schema.Literal('FetchError'),
	status: Schema.Finite,
	url: Schema.String,
})

function createSharedArtifactCollection(input: { artifactId: string; shareKey: string }) {
	return createCollection(
		electricCollectionOptions({
			schema: publicArtifactSelectSchema,
			shapeOptions: {
				url: `${SYNC_ORIGIN}/v1/shared/artifacts/${input.artifactId}`,
				subsetMethod: 'POST',
				parser: ELECTRIC_ROW_PARSER,
				headers: { 'x-share-key': input.shareKey },
				onError: (error) => {
					const fetchError = Option.getOrUndefined(Schema.decodeUnknownOption(ElectricFetchError)(error))
					if (fetchError && [401, 403, 404].includes(fetchError.status)) return
					if (fetchError?.status === 409) return {}
					logger.error('Shared artifact synchronization failed', error)
				},
				backoffOptions: { ...DEFAULT_BACKOFF_OPTIONS, maxRetries: 3 },
			},
			autoIndex: 'eager',
			defaultIndexType: BasicIndex,
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

export function useSharedArtifactCollection(input: { artifactId: string; shareKey: string }) {
	const [collection] = useState(() => createSharedArtifactCollection(input))
	const mounted = useRef(false)
	useMountEffect(() => {
		mounted.current = true
		return () => {
			mounted.current = false
			queueMicrotask(() => {
				if (!mounted.current) void collection.cleanup()
			})
		}
	})
	return collection
}
