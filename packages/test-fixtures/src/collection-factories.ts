/**
 * Collection Factories
 *
 * Pre-configured collection creators for each Electric proxy endpoint.
 * These make it easy to create typed collections for testing.
 */
import { approvalSelectSchema } from '@openlayer/db/tables/approvals'
import { publicArtifactCommentSelectSchema } from '@openlayer/db/tables/artifact-comments'
import { artifactSelectSchema, publicArtifactSelectSchema } from '@openlayer/db/tables/artifacts'
import { conversationEventSelectSchema } from '@openlayer/db/tables/conversation-events'
import { diffCommentSelectSchema } from '@openlayer/db/tables/diff-comments'
import { onlineHostSelectSchema } from '@openlayer/db/tables/online-hosts'
import { sessionSelectSchema } from '@openlayer/db/tables/sessions'
import { taskOrganizationAclSelectSchema } from '@openlayer/db/tables/task-organization-acl'
import { taskWorkspaceSetupForHostSelectSchema } from '@openlayer/db/tables/task-workspace-setup-for-host'
import { taskSelectSchema } from '@openlayer/db/tables/tasks'
import { createCollection, createLiveQueryCollection } from '@tanstack/db'
import { electricCollectionOptions } from '@tanstack/electric-db-collection'

import type { ProxyServer } from './electric-test-context'

// =============================================================================
// Types
// =============================================================================

export type CollectionFactoryOpts = {
	/** The proxy server port to connect to */
	proxyPort: number
	/** Optional error handler */
	onError?: (err: unknown) => void
}

export type CollectionFromServer = {
	/** The proxy server to connect to */
	server: ProxyServer
	/** Optional error handler */
	onError?: (err: unknown) => void
	/** Whether to start syncing immediately (default: true) */
	startSync?: boolean
}

// Helper to normalize options
function normalizeOpts(opts: CollectionFactoryOpts | CollectionFromServer): CollectionFactoryOpts {
	if ('server' in opts) {
		return {
			proxyPort: opts.server.port,
			onError: opts.onError,
		}
	}
	return opts
}

// =============================================================================
// Sessions by Host Collection
// =============================================================================

export function createSessionsByHostCollection(
	opts: (CollectionFactoryOpts | CollectionFromServer) & { hostId: string },
) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: sessionSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v1/sessions/${opts.hostId}`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Tasks Collection
// =============================================================================

export function createTasksCollection(opts: CollectionFactoryOpts | CollectionFromServer) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: taskSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v1/tasks`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Events Collection
// =============================================================================

export function createEventsV2Collection(opts: CollectionFactoryOpts | CollectionFromServer) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: conversationEventSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v2/events`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Diff Comments Collection
// =============================================================================

export function createDiffCommentsV2Collection(opts: CollectionFactoryOpts | CollectionFromServer) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: diffCommentSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v2/diff-comments`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Daemon Approvals Collection (scoped by hostId in auth token)
// =============================================================================

export function createDaemonApprovalsCollection(opts: CollectionFactoryOpts | CollectionFromServer) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: approvalSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v1/daemon/approvals`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Hosts Collection
// =============================================================================

export function createHostsV3Collection(opts: CollectionFactoryOpts | CollectionFromServer) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: onlineHostSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v3/hosts`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => JSON.stringify([item.host_id, item.user_id]),
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Task Organization ACL Collection
// =============================================================================

export function createTaskOrgAclV2Collection(opts: CollectionFactoryOpts | CollectionFromServer) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: taskOrganizationAclSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v2/task-organization-acls`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Task Workspace Setup For Host Collections
// =============================================================================

export function createTaskWorkspaceSetupForHostV2Collection(opts: CollectionFactoryOpts | CollectionFromServer) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: taskWorkspaceSetupForHostSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v2/task-workspace-setup-for-host`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

export function createDaemonWorkspaceSetupCollection(opts: CollectionFactoryOpts | CollectionFromServer) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: taskWorkspaceSetupForHostSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v2/daemon/workspace-setup`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Artifacts Collection
// =============================================================================

/** Artifacts for a specific task */
export function createTaskArtifactsCollection(
	opts: (CollectionFactoryOpts | CollectionFromServer) & { taskId: string },
) {
	const { proxyPort, onError } = normalizeOpts(opts)

	return createCollection(
		electricCollectionOptions({
			schema: artifactSelectSchema,
			shapeOptions: {
				url: `http://localhost:${proxyPort}/v1/tasks/${opts.taskId}/artifacts`,
				subsetMethod: 'POST',
				onError: (err) => {
					onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// Shared Artifact Collection (public, using share key)
// =============================================================================

/** Single shared artifact via share key (no auth required) */
export function createSharedArtifactCollection(opts: {
	proxyPort: number
	artifactId: string
	shareKey: string
	onError?: (err: unknown) => void
}) {
	return createCollection(
		electricCollectionOptions({
			schema: publicArtifactSelectSchema,
			shapeOptions: {
				url: `http://localhost:${opts.proxyPort}/v1/shared/artifacts/${opts.artifactId}`,
				subsetMethod: 'POST',
				headers: {
					'x-share-key': opts.shareKey,
				},
				onError: (err) => {
					opts.onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

/** Comments for a single shared artifact via share key (no auth required). */
export function createSharedArtifactCommentsCollection(opts: {
	proxyPort: number
	artifactId: string
	shareKey: string
	onError?: (err: unknown) => void
}) {
	return createCollection(
		electricCollectionOptions({
			schema: publicArtifactCommentSelectSchema,
			shapeOptions: {
				url: `http://localhost:${opts.proxyPort}/v1/shared/artifacts/${opts.artifactId}/comments`,
				subsetMethod: 'POST',
				headers: { 'x-share-key': opts.shareKey },
				onError: (err) => {
					opts.onError?.(err)
					return {}
				},
			},
			getKey: (item) => item.id,
			syncMode: 'on-demand',
			startSync: true,
		}),
	)
}

// =============================================================================
// LiveQueryCollection Wrapper
// =============================================================================

/**
 * Create a LiveQueryCollection wrapper around an Electric collection.
 * This provides reactive querying capabilities on top of the synced data.
 *
 * NOTE: Uses `any` type casting to avoid complex @tanstack/db generic inference issues.
 * The collections work correctly at runtime; we just bypass strict compile-time checking.
 *
 * @param electricCollection - The Electric collection to wrap
 * @param getKey - Optional key extractor function. Defaults to item.id. Use item.host_id for hosts.
 */
export function wrapWithLiveQuery(electricCollection: any, getKey?: (item: any) => string) {
	return createLiveQueryCollection({
		query: (q: any) => q.from({ items: electricCollection }),
		getKey: getKey ?? ((item: { id: string }) => item.id),
	})
}

export type LiveQueryWrapped = ReturnType<typeof wrapWithLiveQuery>
