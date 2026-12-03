import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { HookCallback, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk'
import matter from 'gray-matter'
import { hash } from 'ohash'

import { extractArtifactSubpath, getArtifactSubpathPrefixes, isArtifactTrashPath } from '@/lib/artifact-subpath'
import { type ArtifactSyncLedger, createArtifactSyncLedger, recordSyncedFile } from '@/lib/artifact-sync-ledger'
import {
	buildDesignResolvedTemplateContext,
	computeSha256Hash,
	getMimeType,
	isAlreadySynced,
	isTextFile,
	toArrayBuffer,
} from '@/lib/artifact-sync-utils'
import { ARTIFACT_TRASH_SKIP_CONTEXT } from '@/lib/artifact-trash'
import type { ISyncManager } from '@/lib/sync-service'
import { logger } from '@/logger'

import { getFilePath, isArtifactPath } from '../whitelist'
import { artifactSyncedNote, getArtifactUrl } from './artifact-url'

export interface ArtifactReadSyncHookDeps {
	getArtifactUrl?: (artifactId: string) => string | undefined
	ledger?: ArtifactSyncLedger
}

export function createArtifactReadSyncHook(
	syncManager: ISyncManager,
	sessionId: string,
	cwd: string,
	taskId: string,
	taskSlug: string | null,
	deps: ArtifactReadSyncHookDeps = {},
): HookCallback {
	const getArtifactUrlFn = deps.getArtifactUrl ?? getArtifactUrl
	const ledger = deps.ledger ?? createArtifactSyncLedger()

	return async (
		input: HookInput,
		_toolUseID: string | undefined,
		options: { signal: AbortSignal },
	): Promise<HookJSONOutput> => {
		if (input.hook_event_name !== 'PostToolUse') {
			return { continue: true }
		}

		const filePath = getFilePath(input.tool_input)
		if (!filePath) {
			return { continue: true }
		}

		if (!isArtifactPath(filePath, cwd)) {
			return { continue: true }
		}

		if (options.signal.aborted) {
			return { continue: true }
		}

		try {
			const resolvedFilePath = filePath.startsWith('/') ? filePath : resolve(cwd, filePath)
			const subpathPrefixes = getArtifactSubpathPrefixes(cwd, taskId, taskSlug)
			if (isArtifactTrashPath(resolvedFilePath, subpathPrefixes)) {
				logger.debug({ sessionId, filePath, taskId }, 'Artifact read sync skipped for reserved trash path')
				return {
					continue: true,
					hookSpecificOutput: {
						hookEventName: 'PostToolUse',
						additionalContext: ARTIFACT_TRASH_SKIP_CONTEXT,
					},
				}
			}
			const fileName = extractArtifactSubpath(resolvedFilePath, subpathPrefixes)
			if (!fileName) {
				logger.debug(
					{ sessionId, filePath, taskId, taskSlug },
					'Artifact path did not resolve to a task subpath',
				)
				return { continue: true }
			}

			const collection = syncManager.getCollection()
			const existingArtifact = collection?.toArray.find((a) => a.file_name === fileName)

			if (existingArtifact?.storage_type === 's3' && !isTextFile(fileName)) {
				const bytes = toArrayBuffer(await readFile(resolvedFilePath))
				const contentHash = await computeSha256Hash(bytes)

				if (existingArtifact.content_hash === contentHash) {
					await recordSyncedFile(ledger, fileName, resolvedFilePath)
					const artifactUrl = getArtifactUrlFn(existingArtifact.id)
					logger.debug({ sessionId, fileName }, 'Artifact read sync skipped: S3 artifact hash matches')
					return {
						continue: true,
						hookSpecificOutput: {
							hookEventName: 'PostToolUse',
							additionalContext: `${artifactSyncedNote(artifactUrl)}`,
						},
					}
				}

				const contentType = getMimeType(fileName)
				const { artifactId } = await syncManager.uploadS3Artifact({
					fileName,
					contentType,
					contentHash,
					fileSizeBytes: bytes.byteLength,
					bytes,
				})

				await recordSyncedFile(ledger, fileName, resolvedFilePath)
				const artifactUrl = getArtifactUrlFn(artifactId)
				logger.info(
					{ sessionId, fileName, artifactId, artifactUrl },
					'S3 artifact re-uploaded after hash mismatch on read',
				)
				return {
					continue: true,
					hookSpecificOutput: {
						hookEventName: 'PostToolUse',
						additionalContext: `${artifactSyncedNote(artifactUrl)}`,
					},
				}
			}

			if (!isTextFile(fileName)) {
				const bytes = toArrayBuffer(await readFile(resolvedFilePath))
				const contentHash = await computeSha256Hash(bytes)
				const contentType = getMimeType(fileName)

				const { artifactId } = await syncManager.uploadS3Artifact({
					fileName,
					contentType,
					contentHash,
					fileSizeBytes: bytes.byteLength,
					bytes,
				})

				await recordSyncedFile(ledger, fileName, resolvedFilePath)
				const artifactUrl = getArtifactUrlFn(artifactId)
				logger.info({ sessionId, fileName, artifactId, artifactUrl }, 'Binary artifact uploaded to S3 on read')
				return {
					continue: true,
					hookSpecificOutput: {
						hookEventName: 'PostToolUse',
						additionalContext: `${artifactSyncedNote(artifactUrl)}`,
					},
				}
			}

			const content = await readFile(resolvedFilePath, 'utf-8')
			const contentHash = hash(content)

			let frontmatter: Record<string, unknown> = {}
			try {
				const { data } = matter(content)
				frontmatter = data
			} catch {}
			const isDesignDiscussion = frontmatter.type === 'design-discussion'

			// Skipping avoids unnecessary operation log entries on repeated reads.
			const syncStatus = isAlreadySynced(syncManager, fileName, contentHash)
			if (syncStatus.synced && existingArtifact?.storage_type !== 's3' && !isDesignDiscussion) {
				await recordSyncedFile(ledger, fileName, resolvedFilePath)
				logger.debug(
					{ sessionId, fileName },
					'Artifact read sync skipped: already synced with same content hash',
				)
				if (syncStatus.artifactId) {
					const artifactUrl = getArtifactUrlFn(syncStatus.artifactId)
					return {
						continue: true,
						hookSpecificOutput: {
							hookEventName: 'PostToolUse',
							additionalContext: `${artifactSyncedNote(artifactUrl)}`,
						},
					}
				}
				return { continue: true }
			}

			logger.info({ sessionId, filePath }, 'Artifact read sync: upserting (new or changed file)')

			const { artifactId, designQuestionsResolved } = await syncManager.upsertArtifact({
				fileName,
				content,
				frontmatter,
				operationType: 'Read',
				operationContents: input.tool_input as Record<string, unknown>,
			})

			await recordSyncedFile(ledger, fileName, resolvedFilePath)
			const artifactUrl = getArtifactUrlFn(artifactId)
			logger.info(
				{ sessionId, fileName, contentLength: content.length, artifactId, artifactUrl },
				'Artifact read synced successfully',
			)

			return {
				continue: true,
				hookSpecificOutput: {
					hookEventName: 'PostToolUse',
					additionalContext: `${artifactSyncedNote(artifactUrl)}${buildDesignResolvedTemplateContext(designQuestionsResolved, frontmatter?.type as string | undefined)}`,
				},
			}
		} catch (error) {
			if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
				logger.debug({ filePath, sessionId }, 'Artifact file not found, skipping sync')
				return { continue: true }
			}
			logger.error({ err: error, sessionId, filePath }, 'Failed to sync artifact on read')
		}

		return { continue: true }
	}
}
