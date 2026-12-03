import { resolve } from 'node:path'

import type { HookCallback, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk'

import { extractArtifactSubpath, getArtifactSubpathPrefixes, isArtifactTrashPath } from '@/lib/artifact-subpath'
import { type ArtifactSyncLedger, createArtifactSyncLedger, recordSyncedFile } from '@/lib/artifact-sync-ledger'
import { buildDesignResolvedTemplateContext, isTextFile, syncFileAtPath } from '@/lib/artifact-sync-utils'
import { ARTIFACT_TRASH_SKIP_CONTEXT } from '@/lib/artifact-trash'
import type { ISyncManager } from '@/lib/sync-service'
import { logger } from '@/logger'

import type { HookServices } from '../types'
import { getFilePath, isArtifactPath } from '../whitelist'
import { artifactSyncedNote, getArtifactUrl } from './artifact-url'

export interface ArtifactSyncHookDeps {
	getArtifactUrl?: (artifactId: string) => string | undefined
	ledger?: ArtifactSyncLedger
	createLinearAttachment?: HookServices['orpc']['integrations']['linear']['createAttachment']
	syncGitHubArtifactBacklink?: HookServices['orpc']['integrations']['github']['syncArtifactBacklink']
}

function getToolName(input: HookInput): string | undefined {
	return (input as { tool_name?: string }).tool_name
}

function getWriteContent(toolInput: unknown): string | undefined {
	if (typeof toolInput === 'object' && toolInput !== null) {
		const input = toolInput as { content?: unknown }
		if (typeof input.content === 'string') {
			return input.content
		}
	}
	return undefined
}

export function createArtifactSyncHook(
	syncManager: ISyncManager,
	sessionId: string,
	cwd: string,
	taskId: string,
	taskSlug: string | null,
	ticketId: string | null,
	ticketProvider: string | null = null,
	services: HookServices | undefined,
	deps: ArtifactSyncHookDeps = {},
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

		const toolName = getToolName(input)
		let filePath: string | undefined

		if (options.signal.aborted) {
			return { continue: true }
		}

		try {
			filePath = getFilePath(input.tool_input)
			if (!filePath) {
				return { continue: true }
			}

			if (!isArtifactPath(filePath, cwd)) {
				return { continue: true }
			}

			logger.info({ sessionId, filePath, toolName }, 'Artifact sync hook triggered for rpi file')

			const resolvedFilePath = filePath.startsWith('/') ? filePath : resolve(cwd, filePath)
			const subpathPrefixes = getArtifactSubpathPrefixes(cwd, taskId, taskSlug)
			if (isArtifactTrashPath(resolvedFilePath, subpathPrefixes)) {
				logger.debug({ sessionId, filePath, taskId }, 'Artifact sync skipped for reserved trash path')
				return {
					continue: true,
					hookSpecificOutput: {
						hookEventName: 'PostToolUse',
						additionalContext: ARTIFACT_TRASH_SKIP_CONTEXT,
					},
				}
			}
			const subpath = extractArtifactSubpath(resolvedFilePath, subpathPrefixes)
			if (!subpath) {
				logger.debug(
					{ sessionId, filePath, taskId, taskSlug },
					'Artifact path did not resolve to a task subpath',
				)
				return { continue: true }
			}
			const fileName = subpath

			let operationType: 'Write' | 'Edit' | 'MultiEdit'
			if (toolName === 'Write' || toolName === 'Edit' || toolName === 'MultiEdit') {
				operationType = toolName
			} else {
				logger.warn({ toolName, sessionId }, 'Unexpected tool name in artifact sync hook')
				operationType = 'Edit'
			}

			const writeContent = operationType === 'Write' ? getWriteContent(input.tool_input) : undefined
			if (operationType === 'Write' && isTextFile(fileName) && !writeContent) {
				logger.warn({ sessionId, filePath }, 'Write tool missing content in tool_input')
				return { continue: true }
			}

			const { artifactId, designQuestionsResolved, documentType } = await syncFileAtPath(
				resolvedFilePath,
				operationType,
				syncManager,
				sessionId,
				subpathPrefixes,
				writeContent,
				input.tool_input as Record<string, unknown>,
			)
			await recordSyncedFile(ledger, fileName, resolvedFilePath)
			const artifactUrl = getArtifactUrlFn(artifactId)

			if (!isTextFile(fileName)) {
				if (ticketProvider === 'github') {
					try {
						const syncGitHubArtifactBacklink =
							deps.syncGitHubArtifactBacklink ?? services?.orpc.integrations.github.syncArtifactBacklink
						if (!syncGitHubArtifactBacklink) throw new Error('GitHub artifact backlink API is unavailable')
						await syncGitHubArtifactBacklink({ taskId })
					} catch (error) {
						logger.warn({ err: error, taskId }, 'Failed to synchronize GitHub artifact backlink')
					}
				}

				return {
					continue: true,
					hookSpecificOutput: {
						hookEventName: 'PostToolUse',
						additionalContext: `${artifactSyncedNote(artifactUrl)}`,
					},
				}
			}

			if (ticketId && artifactUrl && ticketProvider === 'linear') {
				try {
					const createLinearAttachment =
						deps.createLinearAttachment ?? services?.orpc.integrations.linear.createAttachment
					if (!createLinearAttachment) throw new Error('Linear attachment API is unavailable')
					await createLinearAttachment({
						issueId: ticketId,
						url: artifactUrl,
						title: fileName,
					})
					logger.debug({ ticketId, artifactUrl, fileName }, 'Linear attachment created via oRPC')
				} catch (err) {
					logger.warn('Failed to create Linear attachment via oRPC', { err, ticketId })
				}
			}

			if (ticketProvider === 'github') {
				try {
					const syncGitHubArtifactBacklink =
						deps.syncGitHubArtifactBacklink ?? services?.orpc.integrations.github.syncArtifactBacklink
					if (!syncGitHubArtifactBacklink) throw new Error('GitHub artifact backlink API is unavailable')
					await syncGitHubArtifactBacklink({ taskId })
					logger.debug({ taskId }, 'GitHub artifact backlink synchronized via oRPC')
				} catch (error) {
					logger.warn({ err: error, taskId }, 'Failed to synchronize GitHub artifact backlink')
				}
			}

			return {
				continue: true,
				hookSpecificOutput: {
					hookEventName: 'PostToolUse',
					additionalContext: `${artifactSyncedNote(artifactUrl)}${buildDesignResolvedTemplateContext(designQuestionsResolved, documentType)}`,
				},
			}
		} catch (error) {
			if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
				logger.debug({ filePath, sessionId }, 'Artifact file not found, skipping sync')
				return { continue: true }
			}
			logger.error({ err: error, sessionId, filePath, toolName }, 'Failed to sync artifact')
		}

		return { continue: true }
	}
}
