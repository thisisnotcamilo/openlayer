import type { PostToolUseHook } from '@humanlayer/agentlayer-core'

import { recordAttributedAgentActivity } from '@/lib/git/commit-attribution'

export function createCodelayerCommitAttributionHook(input: {
	readonly sessionId: string
	readonly cwd: string
}): PostToolUseHook {
	return (context) => {
		recordAttributedAgentActivity({
			workingDirectory: input.cwd,
			sessionId: input.sessionId,
			toolName: context.toolName,
			toolInput: context.input,
		})
		return context.done()
	}
}
