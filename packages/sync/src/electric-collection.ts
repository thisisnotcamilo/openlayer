import { decodeLegacyJsonbString } from '@openlayer/db/utils/jsonb-parser'
import {
	BasicIndex,
	createCollection,
	type Collection,
	type InferSchemaOutput,
	type StandardSchema,
} from '@tanstack/db'
import { electricCollectionOptions } from '@tanstack/electric-db-collection'

import { defaultCollectionKey } from './collection-key.ts'
import type { CollectionHealthTracker } from './health-tracker.ts'
import { buildElectricSyncUrl, DEFAULT_BACKOFF_OPTIONS, type SyncRouteVersion } from './sync-config.ts'
import { createElectricSyncErrorHandler } from './sync-error-handler.ts'
import { createTrackedFetchClient } from './tracked-fetch.ts'

/**
 * Row parsers for every Electric shape, so legacy string-encoded jsonb reaches app code as objects.
 * Each parser returns `never` because Electric types parsers per row type and a jsonb value fits every one.
 */
export const ELECTRIC_ROW_PARSER = {
	jsonb: (value: string): never => decodeLegacyJsonbString(JSON.parse(value)) as never,
}

export type ElectricCollectionOptions<TSchema extends StandardSchema<object>> = {
	schema: TSchema
	collectionName: string
	syncOrigin: string
	syncVersion: SyncRouteVersion
	routePath: string
	tracker?: CollectionHealthTracker
	headers?: Record<string, string | (() => string) | (() => Promise<string>)>
	/** Replaces the global fetch for every shape request; the tracker still observes it. */
	fetchClient?: typeof fetch
	shouldRetryOnFailure: boolean
	logger: Parameters<typeof createElectricSyncErrorHandler>[0]['logger']
	onCredentialRejected?: () => void
	getKey?: (item: InferSchemaOutput<TSchema>) => string
} & ElectricRowMapping

/**
 * Maps database rows to app rows as they leave the shape stream. `columnMapper` renames columns and
 * also encodes app names in pushed-down filters; `transformer` runs after it on every insert and on
 * every partial update, so it must only touch keys present in the row.
 */
export type ElectricRowMapping = {
	columnMapper?: { encode: (appColumn: string) => string; decode: (dbColumn: string) => string }
	transformer?: (row: Record<string, unknown>) => Record<string, unknown>
}

export function createElectricCollection<TSchema extends StandardSchema<object>>(
	options: ElectricCollectionOptions<TSchema>,
): Collection<InferSchemaOutput<TSchema>, string | number> {
	const getKey = options.getKey ?? defaultCollectionKey
	const shapeOptions: {
		url: string
		subsetMethod: 'POST'
		parser: typeof ELECTRIC_ROW_PARSER
		headers: ElectricCollectionOptions<TSchema>['headers']
		onError: ReturnType<typeof createElectricSyncErrorHandler>
		backoffOptions: typeof DEFAULT_BACKOFF_OPTIONS
		fetchClient?: typeof fetch
		columnMapper?: ElectricRowMapping['columnMapper']
		transformer?: never
	} = {
		url: buildElectricSyncUrl(options.syncOrigin, options.syncVersion, options.routePath),
		subsetMethod: 'POST',
		parser: ELECTRIC_ROW_PARSER,
		headers: options.headers,
		onError: createElectricSyncErrorHandler({
			collectionName: options.collectionName,
			shouldRetryOnFailure: options.shouldRetryOnFailure,
			logger: options.logger,
			onCredentialRejected: options.onCredentialRejected,
		}),
		backoffOptions: DEFAULT_BACKOFF_OPTIONS,
		fetchClient: options.fetchClient,
		columnMapper: options.columnMapper,
		// Electric types transformer rows as `Row<Value>`; app mappings work on plain records.
		transformer: options.transformer as never,
	}
	if (options.tracker !== undefined) {
		shapeOptions.fetchClient = createTrackedFetchClient(
			options.tracker,
			options.collectionName,
			undefined,
			options.fetchClient,
		) as typeof fetch
	}

	// `electricCollectionOptions` loses a caller's Standard Schema type when it
	// flows through its invariant sync callback. Keep that escape hatch inside
	// this adapter so collection consumers retain their precise row type.
	return createCollection(
		electricCollectionOptions({
			schema: options.schema,
			shapeOptions,
			autoIndex: 'eager',
			defaultIndexType: BasicIndex,
			getKey,
			syncMode: 'on-demand',
		}) as never,
	) as never
}
