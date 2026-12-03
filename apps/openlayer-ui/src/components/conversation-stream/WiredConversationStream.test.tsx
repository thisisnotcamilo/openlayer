import type { AgentEventGroup, ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import { render, screen } from '@testing-library/react'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { SessionDetailContext } from '@/components/session-detail/session-detail-context'
import type { SessionDetailContextValue } from '@/components/session-detail/SessionDetailProvider'
import { useExpansionStore } from '@/hooks/stores/expansionStore'

import { WiredConversationStream } from './WiredConversationStream'

vi.mock('./WiredConversationEventRow', () => ({
	WiredConversationEventRow: ({ eventId }: { eventId: string }) => <div data-testid={`event-row-${eventId}`} />,
}))
vi.mock('./WiredAgentGroupEventRow', () => ({
	WiredAgentGroupEventRow: ({ parentAgentEventId }: { parentAgentEventId: string }) => (
		<div data-testid={`agent-group-row-${parentAgentEventId}`} />
	),
}))
vi.mock('./StreamingRowsContainer', () => ({ StreamingRowsContainer: () => null }))

const sessionId = 'session-1'

function conversationEvent(event: Partial<ConversationEvent> & Pick<ConversationEvent, 'id'>): ConversationEvent {
	return { sessionId, eventType: 'tool_call', createdAt: new Date('2026-01-01T00:00:00Z'), ...event }
}

function renderStream(agentGroups: Map<string, AgentEventGroup>, rootEvents: ConversationEvent[]) {
	const context = {
		sessionId,
		session: { task_id: 'task-1', status: 'running' },
		conversation: { rootEvents, agentGroups, allPersistedEventIds: new Set<string>() },
		isRunning: true,
		nextStep: { nextStepVisible: false },
		jumpToBottom: () => {},
		virtualizerRef: { current: null },
		virtualItemsRef: { current: null },
		scrollContainerRef: { current: null },
		visibleEventIndexRef: { current: new Map() },
		visibleItemCountRef: { current: 0 },
		visibleItemsRef: { current: [] },
	} as unknown as SessionDetailContextValue
	return render(
		<SessionDetailContext value={context}>
			<WiredConversationStream />
		</SessionDetailContext>,
	)
}

describe('WiredConversationStream', () => {
	const elementSize = Object.getOwnPropertyDescriptors(HTMLElement.prototype)
	const originalResizeObserver = globalThis.ResizeObserver

	beforeAll(() => {
		// jsdom lays nothing out, so the virtualizer needs a viewport to render any row.
		Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, value: 800 })
		Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, value: 800 })
		globalThis.ResizeObserver = class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	})

	afterAll(() => {
		for (const key of ['offsetHeight', 'offsetWidth'] as const) {
			const descriptor = elementSize[key]
			if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor)
		}
		globalThis.ResizeObserver = originalResizeObserver
	})

	beforeEach(() => useExpansionStore.getState().clear())

	test('shows a sub-agent tool call that waits for approval without the user expanding its group', async () => {
		// Given a collapsed sub-agent group whose child tool call waits for approval
		const parentAgent = conversationEvent({ id: 'agent-call', toolId: 'agent-tool', toolName: 'Agent' })
		const pendingChild = conversationEvent({
			id: 'child-call',
			toolId: 'child-tool',
			toolName: 'Bash',
			parentToolUseId: 'agent-tool',
			approvalStatus: 'pending',
			approvalId: 'approval-1',
		})
		const agentGroups = new Map<string, AgentEventGroup>([
			[
				'agent-tool',
				{
					parentAgent,
					subAgentEvents: [pendingChild],
					toolCallCount: 1,
					latestEvent: pendingChild,
					hasPendingApproval: true,
				},
			],
		])

		// When the session's conversation stream renders
		renderStream(agentGroups, [parentAgent])

		// Then the child's row, which carries the approval prompt, is on screen
		expect(screen.getByTestId('agent-group-row-agent-call')).toBeInTheDocument()
		expect(await screen.findByTestId('event-row-child-call')).toBeInTheDocument()
	})
})
