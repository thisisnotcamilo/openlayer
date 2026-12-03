import type { HookCallback, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk'

import { logger } from '@/logger'

export interface ClaudeTaskDiffCaptureHookOptions {
	readonly taskId: string
	readonly sessionId: string
	readonly requestCapture: () => Promise<void>
}

export function createClaudeTaskDiffCaptureHook(options: ClaudeTaskDiffCaptureHookOptions): HookCallback {
	const { taskId, sessionId, requestCapture } = options
	return async (input: HookInput): Promise<HookJSONOutput> => {
		if (input.hook_event_name !== 'PostToolUse') return { continue: true }

		await requestCapture().catch((cause: unknown) => {
			logger.error({ cause, taskId, sessionId }, 'Failed to request task diff capture')
		})

		return { continue: true }
	}
}
