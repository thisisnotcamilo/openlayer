import type { ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import {
	buildAgentGroups,
	createToolResultsByKey,
	parseContextCompaction,
	parseContextCompactionSummary,
} from '@openlayer/ui/components/conversation-stream'
import { useMemo } from 'react'

import type { RunningSubAgent } from '@/components/InterruptConfirmDialog'
import { useExpansionStore } from '@/hooks/stores/expansionStore'
import type { OrgMember } from '@/hooks/useOrgMembers'
import { getSenderPresentation, hasMultipleResolvedSenders } from '@/lib/sender-presentation'
import { getCurrentTurnEventIds } from '@/utils/current-turn'
import { getNextStepButtonLabel } from '@/utils/next-step-labels'
import { bigintToNumber } from '@/utils/session-transforms'
import { isSyntheticSkillPromptMessage, mapSyntheticSkillPromptsToToolResults } from '@/utils/sidebar-transforms'

interface EventRow {
	id: string
	session_id: string
	event_type: string
	role: string
	content: string | null
	tool_call_id: string | null
	tool_name: string | null
	tool_input_json: unknown
	tool_result_for_id: string | null
	tool_result_content: string | null
	parent_tool_use_id: string | null
	created_at: bigint | number | string | Date | null
	next_step_suggestion?: unknown
	user_id?: string | null
}

interface ApprovalRow {
	id: string
	tool_use_id: string | null
	status: string
	suggestions: unknown
}

export function useSessionEvents({
	eventsQueryData,
	approvalsQueryData,
	queuedMessageUserIds,
	membersMap,
}: {
	eventsQueryData: EventRow[] | undefined
	approvalsQueryData: ApprovalRow[] | undefined
	queuedMessageUserIds: Array<string | null>
	membersMap: Map<string, OrgMember>
}) {
	const eventSenderIds = (eventsQueryData ?? []).map((event) => event.user_id)
	const allSenderIds = [...eventSenderIds, ...queuedMessageUserIds]
	const showSenderNames = hasMultipleResolvedSenders(allSenderIds, membersMap)
	// Shared stream-to-saved membership comes from every raw row, before system,
	// synthetic-prompt or collapsed-group filtering. Never substitute visible IDs.
	const allPersistedEventIds = useMemo<ReadonlySet<string>>(
		() => new Set((eventsQueryData ?? []).map((event) => event.id)),
		[eventsQueryData],
	)
	const approvalsByToolUseId = useMemo(() => {
		const map = new Map<string, { id: string; status: string; suggestions: unknown }>()
		for (const a of approvalsQueryData ?? []) {
			if (a.tool_use_id) {
				map.set(a.tool_use_id, { id: a.id, status: a.status, suggestions: a.suggestions })
			}
		}
		return map
	}, [approvalsQueryData])

	const completedToolIds = useMemo(() => {
		const ids = new Set<string>()
		for (const e of eventsQueryData ?? []) {
			if (e.event_type === 'tool_result' && e.tool_result_for_id) {
				ids.add(e.tool_result_for_id)
			}
		}
		return ids
	}, [eventsQueryData])

	// Compaction summaries ride along their boundary row instead of taking a row
	// of their own: the boundary renders them on demand.
	const compactionSummaries = useMemo<ReadonlyMap<string, string>>(() => {
		const summaries = new Map<string, string>()
		for (const e of eventsQueryData ?? []) {
			if (e.event_type !== 'system') continue
			const summary = parseContextCompactionSummary({ eventType: 'system', content: e.content ?? undefined })
			if (summary) summaries.set(summary.boundaryEventId, summary.summary)
		}
		return summaries
	}, [eventsQueryData])

	// Sort by created_at: forked sessions copy history events with their original timestamps
	// while the new prompt has a current one.
	const events: ConversationEvent[] = useMemo(() => {
		const visibleEventRows = (eventsQueryData ?? [])
			.filter(
				(e) =>
					e.event_type !== 'system' ||
					parseContextCompaction({ eventType: 'system', content: e.content ?? undefined }) !== null,
			)
			.sort((a, b) => {
				const aTime = bigintToNumber(a.created_at) ?? 0
				const bTime = bigintToNumber(b.created_at) ?? 0
				return aTime - bTime
			})
		return visibleEventRows.map((e) => {
			const senderMember = e.user_id ? membersMap.get(e.user_id) : undefined
			const sender = getSenderPresentation(senderMember)
			return {
				id: e.id,
				sessionId: e.session_id,
				eventType: e.event_type as ConversationEvent['eventType'],
				role: e.role as ConversationEvent['role'],
				content: e.content ?? undefined,
				sender,
				toolId: e.tool_call_id ?? undefined,
				toolName: e.tool_name ?? undefined,
				// tool_input_json may come as object (jsonb parsed) or string (already serialized)
				toolInputJson: e.tool_input_json
					? typeof e.tool_input_json === 'string'
						? e.tool_input_json
						: JSON.stringify(e.tool_input_json)
					: undefined,
				toolResultForId: e.tool_result_for_id ?? undefined,
				toolResultContent: e.tool_result_content ?? undefined,
				parentToolUseId: e.parent_tool_use_id ?? undefined,
				isCompleted:
					e.event_type === 'tool_call' && e.tool_call_id ? completedToolIds.has(e.tool_call_id) : undefined,
				approvalId: approvalsByToolUseId.get(e.tool_call_id ?? '')?.id ?? undefined,
				approvalStatus:
					(approvalsByToolUseId.get(e.tool_call_id ?? '')?.status as ConversationEvent['approvalStatus']) ??
					undefined,
				suggestions: approvalsByToolUseId.get(e.tool_call_id ?? '')?.suggestions ?? undefined,
				createdAt: new Date(bigintToNumber(e.created_at) ?? Date.now()),
				nextStepSuggestion: (e.next_step_suggestion ?? undefined) as ConversationEvent['nextStepSuggestion'],
			}
		})
	}, [eventsQueryData, completedToolIds, approvalsByToolUseId, membersMap])

	const toolResultsByKey = useMemo(
		() => mapSyntheticSkillPromptsToToolResults(events, createToolResultsByKey(events)),
		[events],
	)
	const currentTurnEventIds = useMemo(() => getCurrentTurnEventIds(events), [events])

	const {
		agentGroups,
		rootEvents: unfilteredRootEvents,
		hasSubAgents,
	} = useMemo(() => buildAgentGroups(events, toolResultsByKey), [events, toolResultsByKey])
	// Deliberately no subscription to expandedAgents: this hook feeds the session detail
	// provider, so subscribing would re-render the whole page on every expand/collapse.
	const toggleAgentGroup = useExpansionStore((s) => s.toggle)

	/*
	 * The Claude SDK marks synthetic skill prompt messages with `isSynthetic: true`, but that
	 * flag is not stored, so they are detected by content shape. Only top-level skill prompts
	 * are hidden; skill prompts inside subagent calls stay visible for debugging.
	 */
	const rootEvents = useMemo(
		() =>
			unfilteredRootEvents.filter(
				(e) => !(e.role === 'user' && e.eventType === 'message' && isSyntheticSkillPromptMessage(e.content)),
			),
		[unfilteredRootEvents],
	)

	const runningSubAgents: RunningSubAgent[] = useMemo(
		() =>
			[...agentGroups.entries()]
				.filter(([, g]) => !g.parentAgent.isCompleted)
				.map(([toolId, g]) => {
					let displayName = 'Agent'
					let description = ''
					try {
						const agentInput = JSON.parse(g.parentAgent.toolInputJson || '{}')
						displayName = agentInput.subagent_type || 'Agent'
						description = agentInput.description || ''
					} catch {
						/* ignore parse errors */
					}
					return {
						id: toolId,
						displayName,
						description,
						toolCallCount: g.toolCallCount,
					}
				}),
		[agentGroups],
	)

	const pendingApprovalEventIds = useMemo(
		() => events.filter((e) => e.approvalStatus === 'pending').map((e) => e.id),
		[events],
	)

	const hasPendingApprovals = pendingApprovalEventIds.length > 0

	const nextStepEventIds = useMemo(
		() => events.filter((e) => e.nextStepSuggestion?.extraction.type === 'next_step_found').map((e) => e.id),
		[events],
	)

	const mostRecentNextStepLabel = useMemo(() => {
		const lastNextStepEvent = [...events]
			.reverse()
			.find((e) => e.nextStepSuggestion?.extraction.type === 'next_step_found')
		if (lastNextStepEvent?.nextStepSuggestion?.extraction.type === 'next_step_found') {
			return getNextStepButtonLabel(lastNextStepEvent.nextStepSuggestion.extraction.nextStepType)
		}
		return undefined
	}, [events])

	const databaseEventCount = eventsQueryData?.length ?? 0

	return {
		allPersistedEventIds,
		events,
		compactionSummaries,
		toolResultsByKey,
		currentTurnEventIds,
		agentGroups,
		rootEvents,
		hasSubAgents,
		toggleAgentGroup,
		runningSubAgents,
		pendingApprovalEventIds,
		hasPendingApprovals,
		nextStepEventIds,
		mostRecentNextStepLabel,
		databaseEventCount,
		showSenderNames,
	}
}
