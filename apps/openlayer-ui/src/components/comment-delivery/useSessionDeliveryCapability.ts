import type { Session } from '@openlayer/db/tables/sessions'
import type { ArtifactDeliveryCapability } from '@openlayer/ui/artifact-viewer-v2'

import { useCommentBulkActionAccess, useSessionRow } from '@/hooks/useCommentBulkActionAccess'

export function getSessionDeliveryCapability(
	session: Pick<Session, 'id' | 'status'> | null | undefined,
): ArtifactDeliveryCapability {
	if (!session) return { kind: 'copy' }
	if (
		session.status === 'running' ||
		session.status === 'needs_approval' ||
		session.status === 'waiting_for_usage_limit'
	) {
		return { kind: 'queue', sessionId: session.id }
	}
	if (
		session.status === 'ready_for_input' ||
		session.status === 'interrupted' ||
		session.status === 'failed' ||
		session.status === 'lost'
	) {
		return { kind: 'send', sessionId: session.id }
	}
	return { kind: 'copy' }
}

export function useSessionDeliveryCapability({
	sessionId,
}: {
	sessionId: string | undefined
}): ArtifactDeliveryCapability {
	const { session, canSendToSession } = useCommentBulkActionAccess({
		taskId: useSessionRow(sessionId)?.task_id,
		sessionId,
	})
	return canSendToSession ? getSessionDeliveryCapability(session) : { kind: 'copy' }
}
