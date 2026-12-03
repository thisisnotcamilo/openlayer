import type { AgentEventGroup, ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import { beforeEach, describe, expect, test } from 'vitest'

import { useExpansionStore } from '../expansionStore'

const agentGroup = (hasPendingApproval: boolean): AgentEventGroup => ({
	parentAgent: { id: 'parent' } as ConversationEvent,
	subAgentEvents: [],
	toolCallCount: 0,
	latestEvent: null,
	hasPendingApproval,
})

describe('expansionStore', () => {
	beforeEach(() => useExpansionStore.getState().clear())

	test('expands a collapsed sub-agent group whose child waits for approval', () => {
		useExpansionStore.getState().expandAgentGroupsWithPendingApproval(
			new Map([
				['agent-waiting', agentGroup(true)],
				['agent-idle', agentGroup(false)],
			]),
		)

		expect([...useExpansionStore.getState().expandedAgents]).toEqual(['agent-waiting'])
	})

	test('keeps groups the user already expanded', () => {
		useExpansionStore.getState().expand('agent-open')

		useExpansionStore
			.getState()
			.expandAgentGroupsWithPendingApproval(new Map([['agent-waiting', agentGroup(true)]]))

		expect(useExpansionStore.getState().expandedAgents).toEqual(new Set(['agent-open', 'agent-waiting']))
	})
})
