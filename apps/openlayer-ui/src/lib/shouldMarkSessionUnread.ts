import type { Session } from '@openlayer/db/tables/sessions'

export type SessionChangeMessage = {
	type: 'insert' | 'update' | 'delete'
	value: Session
	previousValue?: Session
}

/**
 * Only ready_for_input qualifies. needs_approval is excluded
 * because its existing pulsing icon already covers the slot, and the
 * status-icon-precedence rule would hide the bullet anyway.
 */
export function shouldMarkSessionUnread(
	change: SessionChangeMessage,
	currentSessionId: string | null,
	userId: string | undefined,
): boolean {
	if (change.type !== 'update') return false

	const prev = change.previousValue?.status
	const next = change.value.status
	if (next !== 'ready_for_input') return false
	if (prev === 'ready_for_input') return false

	if (userId && change.value.created_by !== userId) return false

	if (currentSessionId === change.value.id) return false

	return true
}
