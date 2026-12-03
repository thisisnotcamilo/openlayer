import { BlockCommentComposer, type AnchorV2, type BlockCommentSubmission } from '@openlayer/ui/artifact-viewer-v2'

export interface ArtifactCommentComposerProps {
	artifactId: string
	composer: { anchor: AnchorV2; rect: DOMRect } | null
	submitComment: (submission: BlockCommentSubmission) => Promise<boolean>
	closeComposer: () => void
	dismissTarget: () => void
	submitVerdict: (kind: 'deletion' | 'approval') => void
	currentUserDisplayName: string | undefined
	currentUserAvatarUrl: string | undefined
}

export function ArtifactCommentComposer({
	artifactId,
	composer,
	submitComment,
	closeComposer,
	dismissTarget,
	submitVerdict,
	currentUserDisplayName,
	currentUserAvatarUrl,
}: ArtifactCommentComposerProps) {
	if (!composer) return null
	return (
		<BlockCommentComposer
			artifactId={artifactId}
			anchor={composer.anchor}
			blockRect={composer.rect}
			onSubmit={submitComment}
			onCloseComposer={closeComposer}
			onDismissTarget={dismissTarget}
			onSubmitVerdict={submitVerdict}
			currentUserDisplayName={currentUserDisplayName}
			currentUserAvatarUrl={currentUserAvatarUrl}
		/>
	)
}
