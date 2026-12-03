import {
	buildAgentGroups,
	type ConversationEvent,
	createToolResultsByKey,
} from '@openlayer/ui/components/conversation-stream'

let eventIdCounter = 1
let toolIdCounter = 1

function nextEventId() {
	return String(eventIdCounter++)
}

function nextToolId() {
	return `tool_${toolIdCounter++}`
}

interface MockOptions {
	eventCount?: number
	scenario?: StressScenario
	largeContentBytes?: number
	subAgentEventCount?: number
}

export type StressScenario =
	| 'mixed'
	| 'flat'
	| 'large-results'
	| 'large-expanded-agent'
	| 'many-agents'
	| 'many-approvals'

function makeLargeText(bytes: number, label: string): string {
	const line = `${label}: Lorem ipsum dolor sit amet, consectetur adipiscing elit. 0123456789\n`
	return line.repeat(Math.max(1, Math.ceil(bytes / line.length))).slice(0, bytes)
}

function pushMessage(events: ConversationEvent[], role: 'user' | 'assistant', content: string, createdAt: Date) {
	events.push({ id: nextEventId(), sessionId: 'session-1', eventType: 'message', role, content, createdAt })
}

function pushToolPair(
	events: ConversationEvent[],
	params: {
		toolName: string
		toolInput: Record<string, unknown>
		resultContent?: string
		createdAt: Date
		parentToolUseId?: string
		approvalStatus?: ConversationEvent['approvalStatus']
		approvalId?: string
	},
) {
	const toolId = nextToolId()
	events.push({
		id: nextEventId(),
		sessionId: 'session-1',
		eventType: 'tool_call',
		toolId,
		toolName: params.toolName,
		toolInputJson: JSON.stringify(params.toolInput),
		parentToolUseId: params.parentToolUseId,
		approvalStatus: params.approvalStatus,
		approvalId: params.approvalId,
		isCompleted: !params.approvalStatus || params.approvalStatus !== 'pending',
		createdAt: params.createdAt,
	})

	if (params.approvalStatus === 'pending') return toolId

	events.push({
		id: nextEventId(),
		sessionId: 'session-1',
		eventType: 'tool_result',
		toolResultForId: toolId,
		toolResultContent: params.resultContent ?? 'ok',
		parentToolUseId: params.parentToolUseId,
		createdAt: new Date(params.createdAt.getTime() + 1),
	})

	return toolId
}

function generatedAgentTool(index: number): { toolName: string; toolInput: Record<string, unknown> } {
	switch (index % 3) {
		case 0:
			return {
				toolName: 'Read',
				toolInput: { file_path: `src/generated/file-${index}.ts`, offset: 1, limit: 120 },
			}
		case 1:
			return { toolName: 'Grep', toolInput: { pattern: `symbol_${index}`, path: 'src/' } }
		default:
			return {
				toolName: 'Bash',
				toolInput: { command: `bun vitest run shard-${index}`, description: `Run shard ${index}` },
			}
	}
}

function generatedStressTool(index: number): { toolName: string; toolInput: Record<string, unknown> } {
	switch (index % 5) {
		case 0:
			return { toolName: 'Read', toolInput: { file_path: `src/module-${index}.ts`, offset: 1, limit: 100 } }
		case 1:
			return {
				toolName: 'Grep',
				toolInput: { pattern: `pattern_${index}`, path: 'src/', output_mode: 'content' },
			}
		case 2:
			return {
				toolName: 'Edit',
				toolInput: { file_path: `src/module-${index}.ts`, old_string: 'before', new_string: 'after' },
			}
		case 3:
			return {
				toolName: 'Bash',
				toolInput: { command: `bun vitest run test-${index}`, description: `Run test ${index}` },
			}
		default:
			return {
				toolName: 'TodoWrite',
				toolInput: {
					todos: [
						{ content: `Todo ${index}`, status: 'in_progress', activeForm: `Doing ${index}` },
						{
							content: `Todo ${index + 1}`,
							status: 'pending',
							activeForm: `Planning ${index + 1}`,
						},
					],
				},
			}
	}
}

function finalizeStressEvents(events: ConversationEvent[]) {
	const toolResultsByKey = createToolResultsByKey(events)
	return { events, agentGroups: buildAgentGroups(events, toolResultsByKey).agentGroups }
}

export function generateStressConversation(options: MockOptions = {}) {
	const {
		eventCount = 500,
		scenario = 'mixed',
		largeContentBytes = 25_000,
		subAgentEventCount = Math.max(50, eventCount - 2),
	} = options

	eventIdCounter = 1
	toolIdCounter = 1

	const events: ConversationEvent[] = []
	const baseTime = Date.now() - eventCount * 1000
	const timestamp = (index: number) => new Date(baseTime + index * 1000)

	if (scenario === 'large-expanded-agent') {
		pushMessage(events, 'user', 'Please investigate this repository with a large sub-agent trace.', timestamp(0))
		const agentToolId = nextToolId()
		events.push({
			id: nextEventId(),
			sessionId: 'session-1',
			eventType: 'tool_call',
			toolId: agentToolId,
			toolName: 'Agent',
			toolInputJson: JSON.stringify({
				subagent_type: 'codebase-analyzer',
				description: `Large expanded group with ${subAgentEventCount} child events`,
				prompt: 'Walk the entire codebase and report findings.',
			}),
			isCompleted: true,
			createdAt: timestamp(1),
		})

		for (let i = 0; i < subAgentEventCount; i++) {
			const generatedTool = generatedAgentTool(i)
			pushToolPair(events, {
				...generatedTool,
				resultContent: `result ${i}`,
				createdAt: timestamp(i + 2),
				parentToolUseId: agentToolId,
			})
		}

		events.push({
			id: nextEventId(),
			sessionId: 'session-1',
			eventType: 'tool_result',
			toolResultForId: agentToolId,
			toolResultContent: JSON.stringify([{ type: 'text', text: 'Completed large sub-agent analysis.' }]),
			createdAt: timestamp(subAgentEventCount + 3),
		})

		pushMessage(events, 'assistant', 'Finished the large sub-agent run.', timestamp(subAgentEventCount + 4))
		return finalizeStressEvents(events)
	}

	for (let i = 0; events.length < eventCount; i++) {
		const current = timestamp(i)
		const remaining = eventCount - events.length

		if (scenario === 'many-agents' && i % 8 === 2 && remaining > 4) {
			const agentToolId = nextToolId()
			events.push({
				id: nextEventId(),
				sessionId: 'session-1',
				eventType: 'tool_call',
				toolId: agentToolId,
				toolName: 'Agent',
				toolInputJson: JSON.stringify({
					subagent_type: `agent-${i}`,
					description: `Short agent group ${i}`,
					prompt: 'Inspect one subsystem.',
				}),
				isCompleted: true,
				createdAt: current,
			})
			pushToolPair(events, {
				toolName: 'Read',
				toolInput: { file_path: `src/subsystem-${i}/index.ts` },
				resultContent: `subsystem ${i}`,
				createdAt: timestamp(i + 1),
				parentToolUseId: agentToolId,
			})
			continue
		}

		if (i % 6 === 0) {
			pushMessage(events, 'user', `User prompt ${i}: inspect a performance-sensitive session.`, current)
			continue
		}

		if (i % 6 === 1) {
			pushMessage(
				events,
				'assistant',
				scenario === 'large-results'
					? makeLargeText(largeContentBytes, `assistant-message-${i}`)
					: `Assistant response ${i}: I will inspect the relevant files and commands.`,
				current,
			)
			continue
		}

		if (scenario === 'many-approvals' && i % 4 === 0) {
			pushToolPair(events, {
				toolName: i % 8 === 0 ? 'Write' : 'Bash',
				toolInput:
					i % 8 === 0
						? { file_path: `src/generated/approval-${i}.ts`, content: 'export const value = true' }
						: { command: `rm -rf /tmp/generated-${i}`, description: `Dangerous command ${i}` },
				createdAt: current,
				approvalStatus: 'pending',
				approvalId: `approval-${i}`,
			})
			continue
		}

		const generatedTool = generatedStressTool(i)
		pushToolPair(events, {
			...generatedTool,
			resultContent:
				scenario === 'large-results'
					? makeLargeText(largeContentBytes, `tool-result-${i}`)
					: `tool result ${i}`,
			createdAt: current,
		})
	}

	return finalizeStressEvents(events.slice(0, eventCount))
}
