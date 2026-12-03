type StreamConversationEventLike = {
	conversation_event_id: string
	message_seq: number
	timestamp: number
	id?: string
}

type StreamBlockStartLike = {
	conversation_event_id: string
	message_seq: number
	timestamp: number
}

export function findNewestStreamEventAlreadyDeliveredBySync(
	streamConversationEvents: StreamConversationEventLike[],
	syncedConversationEventIds: ReadonlySet<string>,
): StreamConversationEventLike | null {
	let newestStreamEventAlreadyDeliveredBySync: StreamConversationEventLike | null = null

	for (const event of streamConversationEvents) {
		if (!syncedConversationEventIds.has(event.conversation_event_id)) continue
		if (
			!newestStreamEventAlreadyDeliveredBySync ||
			compareStreamTimelinePosition(event, newestStreamEventAlreadyDeliveredBySync) > 0
		) {
			newestStreamEventAlreadyDeliveredBySync = event
		}
	}

	return newestStreamEventAlreadyDeliveredBySync
}

export function shouldHideStreamBlockBecauseNewerSyncRowsRendered(
	block: StreamBlockStartLike,
	newestStreamEventAlreadyDeliveredBySync: StreamConversationEventLike | null,
	syncedConversationEventIds: ReadonlySet<string>,
): boolean {
	if (!newestStreamEventAlreadyDeliveredBySync) return false
	if (syncedConversationEventIds.has(block.conversation_event_id)) return false

	return compareStreamTimelinePosition(block, newestStreamEventAlreadyDeliveredBySync) < 0
}

function compareStreamTimelinePosition(
	a: { message_seq: number; timestamp: number; id?: string; conversation_event_id?: string },
	b: { message_seq: number; timestamp: number; id?: string; conversation_event_id?: string },
) {
	const messageSeqDiff = a.message_seq - b.message_seq
	if (messageSeqDiff !== 0) return messageSeqDiff

	const timestampDiff = a.timestamp - b.timestamp
	if (timestampDiff !== 0) return timestampDiff

	return (a.conversation_event_id ?? a.id ?? '').localeCompare(b.conversation_event_id ?? b.id ?? '')
}
