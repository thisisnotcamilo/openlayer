import { artifactSelectSchema } from '@openlayer/db/tables/artifacts'
import { AWAIT_TX_TIMEOUT, createElectricSyncErrorHandler } from '@openlayer/sync'
import { BasicIndex, createCollection, createLiveQueryCollection, createOptimisticAction } from '@tanstack/db'
import { electricCollectionOptions } from '@tanstack/electric-db-collection'
import { hash } from 'ohash'
import { uuidv7 } from 'uuidv7'

import { recordCredentialRejected } from '@/lib/credential-rejection'
import { logger } from '@/logger'
import type { ORPCClient } from '@/orpc/client'

import { DEFAULT_BACKOFF_OPTIONS } from '../types'

export interface ArtifactUpsertInput {
	fileName: string
	content: string
	sessionId: string
	operationType: 'Write' | 'Edit' | 'MultiEdit' | 'Read'
	operationContents: Record<string, unknown>
	frontmatter?: Record<string, unknown>
}

export interface ArtifactActions {
	upsertArtifact(input: ArtifactUpsertInput): Promise<{ artifactId: string; designQuestionsResolved?: boolean }>
}

export function createArtifactsCollection(syncOrigin: string, token: string, taskId: string) {
	logger.debug({ taskId }, 'Initializing artifacts electric collection for task')
	const artifactsElectricCollection = createCollection(
		electricCollectionOptions({
			schema: artifactSelectSchema,
			shapeOptions: {
				url: `${syncOrigin}/v1/tasks/${taskId}/artifacts`,
				subsetMethod: 'POST',
				headers: {
					'x-daemon-authorization': token,
				},
				onError: createElectricSyncErrorHandler({
					collectionName: 'artifacts',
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
			startSync: true,
		}),
	)
	logger.debug({ taskId }, 'Artifacts electric collection initialized')

	const collection = createLiveQueryCollection({
		query: (q) => q.from({ artifacts: artifactsElectricCollection }),
		getKey: (item) => item.id,
	})

	function createActions(orpc: ORPCClient, actionsTaskId: string): ArtifactActions {
		// Keyed by optimistic action ID to support concurrent upserts (AgentLayer runs hooks in parallel).
		const pendingUpserts = new Map<
			string,
			PromiseWithResolvers<{
				artifactId: string
				transactionId: string
				created: boolean
				designQuestionsResolved?: boolean
			}>
		>()

		const upsertAction = createOptimisticAction<ArtifactUpsertInput & { taskId: string; id: string }>({
			onMutate: ({ id, fileName, content, frontmatter }) => {
				const existing = collection.toArray.find((a) => a.file_name === fileName)
				if (existing) {
					artifactsElectricCollection.update(existing.id, (draft) => {
						draft.content = content
						draft.content_hash = hash(content)
						draft.frontmatter = frontmatter ?? draft.frontmatter
						draft.last_updated_at = BigInt(Date.now())
					})
				} else {
					// Placeholder user values pass schema validation and are overwritten when Electric
					// delivers the real server-side row.
					artifactsElectricCollection.insert({
						id,
						task_id: actionsTaskId,
						task_slug: null,
						file_name: fileName,
						content,
						content_hash: hash(content),
						frontmatter: frontmatter ?? {},
						resource_owner_user_id: '',
						created_by: '',
						created_at: BigInt(Date.now()),
						last_updated_at: BigInt(Date.now()),
						share_key: null,
						shared_by: null,
						share_enabled: false,
						public_permission: 'off',
						is_deleted: false,
						storage_type: 'postgres',
						s3_key: null,
						content_type: null,
						file_size_bytes: null,
					})
				}
			},
			mutationFn: async ({
				id,
				taskId: txTaskId,
				sessionId,
				fileName,
				content,
				operationType,
				operationContents,
				frontmatter,
			}) => {
				let result: {
					artifactId: string
					transactionId: string
					created: boolean
					designQuestionsResolved?: boolean
				}
				try {
					result = await orpc.artifacts.upsert({
						id,
						taskId: txTaskId,
						sessionId,
						fileName,
						content,
						operationType: operationType as 'Write' | 'Edit' | 'MultiEdit',
						operationContents,
						frontmatter,
					})
				} catch (error) {
					logger.error(
						{ err: error, taskId: txTaskId, fileName, operationType },
						'Optimistic upsert: API call failed, rolling back optimistic state',
					)
					const deferred = pendingUpserts.get(id)
					if (deferred) {
						deferred.reject(error)
						pendingUpserts.delete(id)
					}
					throw error
				}

				const deferred = pendingUpserts.get(id)
				if (deferred) {
					deferred.resolve(result)
					pendingUpserts.delete(id)
				}

				// If this throws, TanStack DB's Transaction.commit() rolls back and drops the optimistic
				// overlay. The data IS persisted server-side; sync will eventually deliver it.
				try {
					await artifactsElectricCollection.utils.awaitTxId(Number(result.transactionId), AWAIT_TX_TIMEOUT)
				} catch (error) {
					logger.error(
						{ err: error, taskId: txTaskId, fileName, transactionId: result.transactionId },
						'Optimistic upsert: sync confirmation timed out — optimistic state will be rolled back. Data was persisted server-side.',
					)
					throw error
				}

				return result
			},
		})

		async function upsertArtifact(
			input: ArtifactUpsertInput,
		): Promise<{ artifactId: string; designQuestionsResolved?: boolean }> {
			const id = uuidv7()
			const deferred = Promise.withResolvers<{
				artifactId: string
				transactionId: string
				created: boolean
				designQuestionsResolved?: boolean
			}>()
			pendingUpserts.set(id, deferred)
			upsertAction({ ...input, id, taskId: actionsTaskId })
			const result = await deferred.promise
			return { artifactId: result.artifactId, designQuestionsResolved: result.designQuestionsResolved }
		}

		return { upsertArtifact }
	}

	return {
		collection,
		createActions,
		cleanup: async () => {
			await collection.cleanup()
			await artifactsElectricCollection.cleanup()
		},
	}
}
