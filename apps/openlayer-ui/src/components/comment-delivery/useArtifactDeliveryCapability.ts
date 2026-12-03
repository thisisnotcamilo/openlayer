import type { Session } from '@openlayer/db/tables/sessions'
import type { ArtifactDeliveryCapability } from '@openlayer/ui/artifact-viewer-v2'

import { useCommentBulkActionAccess } from '@/hooks/useCommentBulkActionAccess'

import { getSessionDeliveryCapability } from './useSessionDeliveryCapability'

/**
 * Artifact feedback is addressed to a task, and the focused session can belong to another one,
 * so a session outside the task copies rather than sends, as does a session the user cannot prompt.
 */
export function getArtifactDeliveryCapability(
	session: Pick<Session, 'id' | 'task_id' | 'status'> | null | undefined,
	taskId: string,
	canSendToSession: boolean,
): ArtifactDeliveryCapability {
	if (!session || session.task_id !== taskId || !canSendToSession) return { kind: 'copy' }
	return getSessionDeliveryCapability(session)
}

export function useArtifactDeliveryCapability({
	sessionId,
	taskId,
}: {
	sessionId: string | undefined
	taskId: string
}): ArtifactDeliveryCapability {
	const { session, canSendToSession } = useCommentBulkActionAccess({ taskId, sessionId })
	return getArtifactDeliveryCapability(session, taskId, canSendToSession)
}
