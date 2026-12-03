import type { HookCallback, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk'

import { getTaskArtifactsUrl, getTaskDeepLinkUrl } from '@/lib/task-urls'
import { logger } from '@/logger'

export interface SkillTaskUrlHookDeps {
	getTaskArtifactsUrl?: (taskId: string) => string | undefined
	getTaskDeepLinkUrl?: (taskId: string) => string | undefined
}

function getSkillName(toolName: string, toolInput: unknown): string | null {
	if (toolName !== 'Skill') return null
	if (typeof toolInput === 'object' && toolInput !== null) {
		return (toolInput as { skill?: string }).skill || null
	}
	return null
}

/** Gives the model the real task URLs so it fills the PR template header instead of inventing links. */
export function createSkillTaskUrlHook(taskId: string | null, deps: SkillTaskUrlHookDeps = {}): HookCallback {
	const getTaskArtifactsUrlFn = deps.getTaskArtifactsUrl ?? getTaskArtifactsUrl
	const getTaskDeepLinkUrlFn = deps.getTaskDeepLinkUrl ?? getTaskDeepLinkUrl

	if (!taskId) {
		return async () => ({ continue: true })
	}

	return async (
		input: HookInput,
		_toolUseID: string | undefined,
		_options: { signal: AbortSignal },
	): Promise<HookJSONOutput> => {
		if (input.hook_event_name !== 'PostToolUse') {
			return { continue: true }
		}

		const toolName = (input as { tool_name?: string }).tool_name ?? ''
		const skillName = getSkillName(toolName, input.tool_input)

		if (skillName !== 'rpi:describe-pr') {
			return { continue: true }
		}

		const artifactsUrl = getTaskArtifactsUrlFn(taskId)
		const deepLinkUrl = getTaskDeepLinkUrlFn(taskId)

		const urls = [
			artifactsUrl ? `Artifacts: ${artifactsUrl}` : undefined,
			deepLinkUrl ? `Deep link: ${deepLinkUrl}` : undefined,
		].filter((url) => url !== undefined)
		if (urls.length === 0) return { continue: true }

		logger.info({ taskId, artifactsUrl, deepLinkUrl }, 'Providing task URLs for rpi:describe-pr')

		return {
			continue: true,
			hookSpecificOutput: {
				hookEventName: 'PostToolUse',
				additionalContext: `Task URLs: ${urls.join(' | ')}`,
			},
		}
	}
}
