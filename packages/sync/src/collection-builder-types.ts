import type { Logger } from '@openlayer/logger'
import type { IndexConstructor, InferSchemaOutput, StandardSchema } from '@tanstack/db'
import type { QueryClient } from '@tanstack/query-core'
import type z from 'zod/v4'

import type { CollectionKeyOption } from './collection-key.ts'
import type { ElectricRowMapping } from './electric-collection.ts'
import type { CollectionHealthTracker } from './health-tracker.ts'
import type { SyncRouteVersion } from './sync-config.ts'
import type { SyncQueryPagination } from './sync-query-helpers.ts'

type IndexDefinition<T> = {
	field: (row: T) => unknown
	name: string
	indexType: IndexConstructor
}

export type BrowserCollectionConfig<TSchema extends StandardSchema<object>> = {
	schema: TSchema
	routePath: string
	collectionName: string
	indexes?: IndexDefinition<InferSchemaOutput<TSchema>>[]
	/** Pin this collection to a specific proxy route version instead of the default v2 route. */
	routeVersion?: SyncRouteVersion
} & ElectricRowMapping &
	CollectionKeyOption<InferSchemaOutput<TSchema>>

export type BrowserCollectionDeps = {
	syncOrigin: string
	/** Sends every shape request. It carries the credential (session cookie or bearer), so no header is added here. */
	fetchClient: typeof fetch
	shouldRetryOnFailure: boolean
	tracker: CollectionHealthTracker
	logger: Logger
}

type BrowserQueryProcedure = (input: Record<string, unknown>) => Promise<{ rows: unknown[] }>

export type BrowserQueryCollectionConfig<TSchema extends z.ZodType<Record<string, unknown>>> = {
	collectionName: string
	procedure: (apiClient: unknown) => BrowserQueryProcedure
	rowSchema: TSchema
	bigIntFields?: (keyof z.output<TSchema>)[]
	indexes?: IndexDefinition<z.output<TSchema>>[]
	refetchInterval?: number | false
	extraInput?: Record<string, unknown>
	pagination?: SyncQueryPagination
} & CollectionKeyOption<z.output<TSchema>>

export type BrowserQueryCollectionDeps = {
	apiClient: unknown
	tracker: CollectionHealthTracker
	queryClient: QueryClient
	id?: string
	logger?: Logger
}
