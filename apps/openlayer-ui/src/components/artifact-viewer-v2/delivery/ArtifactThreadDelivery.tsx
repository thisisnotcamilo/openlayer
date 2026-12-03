import { ThreadDeliveryControl, type ProjectedCommentThread } from '@openlayer/ui/artifact-viewer-v2'

import type { ArtifactReviewDelivery } from '../ArtifactViewerV2'
import { useThreadArtifactDelivery } from './useThreadArtifactDelivery'

export function ArtifactThreadDelivery({
	artifactId,
	fileName,
	delivery: { capability, resolveBatch },
	thread,
}: {
	artifactId: string
	fileName: string
	delivery: ArtifactReviewDelivery
	thread: ProjectedCommentThread
}) {
	const delivery = useThreadArtifactDelivery({ artifactId, fileName, thread, capability, resolveBatch })

	if (capability.kind === 'copy') {
		return (
			<ThreadDeliveryControl
				capability={capability}
				pending={delivery.pending}
				error={delivery.error}
				onCopy={() => void delivery.copy()}
			/>
		)
	}
	return (
		<ThreadDeliveryControl
			capability={capability}
			pending={delivery.pending}
			error={delivery.error}
			onDeliver={() => void delivery.deliver('send')}
		/>
	)
}
