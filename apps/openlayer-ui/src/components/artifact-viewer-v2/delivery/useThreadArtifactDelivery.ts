import {
	exportThreadFeedbackMarkdown,
	type ArtifactDeliveryCapability,
	type ProjectedCommentThread,
} from '@openlayer/ui/artifact-viewer-v2'
import { useCallback } from 'react'

import { useArtifactFeedbackDelivery, type ArtifactFeedbackDeliveryState } from './useArtifactFeedbackDelivery'

export type ThreadArtifactDeliveryState = ArtifactFeedbackDeliveryState

export function useThreadArtifactDelivery({
	artifactId,
	fileName,
	thread,
	capability,
	resolveBatch,
}: {
	artifactId: string
	fileName: string
	thread: ProjectedCommentThread
	capability: ArtifactDeliveryCapability
	resolveBatch: (input: { artifactId: string; rootCommentIds: string[] }) => Promise<unknown>
}): ThreadArtifactDeliveryState {
	const exportFeedback = useCallback(
		() => exportThreadFeedbackMarkdown({ artifactId, fileName }, thread),
		[artifactId, fileName, thread],
	)
	return useArtifactFeedbackDelivery({ artifactId, capability, exportFeedback, resolveBatch })
}
