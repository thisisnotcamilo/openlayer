import type { PostToolUseHook } from '@humanlayer/agentlayer-core'
import { Effect } from 'effect'

import type { TaskDiffRuntime } from '@/effects/runtime'
import { TaskDiffServiceRegistry } from '@/effects/services/task-diff/task-diff-service-registry.service'
import { isApplyPatchTool, isEditTool, isShellTool, isWriteTool } from '@/lib/artifact-sync-utils'
import { logger } from '@/logger'

export interface CodelayerTaskDiffCaptureHookOptions {
	readonly taskId: string
	readonly sessionId: string
	readonly services: { readonly daemonRuntime: TaskDiffRuntime }
}

export function isTaskDiffCaptureTool(toolName: string): boolean {
	return isWriteTool(toolName) || isEditTool(toolName) || isApplyPatchTool(toolName) || isShellTool(toolName)
}

export function createCodelayerTaskDiffCaptureHook({
	taskId,
	sessionId,
	services,
}: CodelayerTaskDiffCaptureHookOptions): PostToolUseHook {
	return async (context) => {
		const { toolName } = context
		if (!isTaskDiffCaptureTool(toolName)) return context.done()

		await services.daemonRuntime
			.runPromise(
				Effect.gen(function* () {
					const registry = yield* TaskDiffServiceRegistry
					yield* registry.requestCapture({ taskId, sessionId })
				}),
			)
			.catch((cause: unknown) => {
				logger.error({ cause, taskId, sessionId, toolName }, 'Failed to request task diff capture')
			})

		return context.done()
	}
}
