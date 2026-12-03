import type { ConversationEvent } from '@openlayer/ui/components/conversation-stream'

export type SmartEntryTarget =
	| { kind: 'pending-approval'; eventId: string; parentToolUseId: string | undefined }
	| { kind: 'bottom' }

/**
 * A non-null id that does not appear in events falls through to 'bottom' because
 * the live-query join can lag the events array by one render.
 */
export function selectSmartEntryTarget(
	oldestPendingApprovalEventId: string | null,
	events: Pick<ConversationEvent, 'id' | 'parentToolUseId'>[],
): SmartEntryTarget {
	if (oldestPendingApprovalEventId === null) return { kind: 'bottom' }
	const target = events.find((e) => e.id === oldestPendingApprovalEventId)
	if (!target) return { kind: 'bottom' }
	return {
		kind: 'pending-approval',
		eventId: target.id,
		parentToolUseId: target.parentToolUseId,
	}
}
