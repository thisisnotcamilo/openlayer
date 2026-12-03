export { collectAnchorBlocks, createWholeBlockAnchor } from './anchor/block-text-offsets'
export { parseAnchorV2 } from './anchor/resolve'
export type { AnchorPlacement, AnchorV2 } from './anchor/types'
export { ArtifactCommentDeleteDialog } from './comments/ArtifactCommentDeleteDialog'
export { type ArtifactCommentEditInput } from './comments/ArtifactCommentThread'
export {
	ArtifactCommentRailComposition,
	type ArtifactCommentDeleteRequest,
} from './comments/ArtifactCommentRailComposition'
export { visibilityRevealing, visibleThreads, type CommentThreadBucket } from './comments/comment-visibility'
export { useCommentVisibilityPreference } from './comments/comment-visibility-preference'
export { decideCommentDeepLink, revealDeepLinkTarget } from './comments/comment-deep-link'
export { collectDismissedThreads, type DismissingThread } from './comments/thread-dismissal'
export { ArtifactSelectionToolbar } from './comments/ArtifactSelectionToolbar'
export {
	projectArtifactComments,
	type ArtifactCommentProjectionRow,
	type ArtifactCommentProjection,
	type CommentProjectionIdentity,
	type ProjectedCommentThread,
} from './comments/project-comments'
export { decideDocumentReviewClick, deriveDocumentReviewFacts } from './comments/document-review'
export {
	createV2CommentPersistence,
	requireTaskScope,
	type CreateV2CommentInput,
	type CreateV2ReplyInput,
} from './comments/optimistic-create'
export type {
	ArtifactCommentPersistence,
	ArtifactControllerView,
	ArtifactPresentationHandle,
	ArtifactFoldPort,
	ArtifactOutlinePreference,
	ArtifactOutlinePreferencePort,
	ArtifactReviewIdentity,
	ArtifactScrollRestorationPort,
	ArtifactScrollSnapshot,
	ArtifactScrollSnapshotInput,
} from './controller/types'
export { useArtifactController } from './controller/useArtifactController'
export { isArtifactCommentRootActive, useArtifactCommentFocusStore } from './controller/transient-focus-store'
export { useActiveOutlineStore } from './controller/useActiveOutlineSection'
export { BulkDeliveryControl } from './delivery/BulkDeliveryControl'
export { ThreadDeliveryControl } from './delivery/ThreadDeliveryControl'
export type {
	ArtifactDeliveryCapability,
	ArtifactDeliveryMode,
	ArtifactDeliveryResult,
} from './delivery/types'
export { ArtifactVersionDiff, getArtifactVersionDiffLineCounts } from './diff/ArtifactVersionDiff'
export {
	exportFeedbackMarkdown,
	exportThreadFeedbackMarkdown,
	type ExportedArtifactFeedback,
} from './export/export-feedback'
export { BlockCommentComposer, type BlockCommentSubmission } from './compose/BlockCommentComposer'
export { ArtifactDocument } from './layout/ArtifactDocument'
export { ArtifactViewerV2 } from './layout/ArtifactViewerV2'
export { createArtifactSidePanelTraceSession } from './trace/artifact-side-panel-trace'
export { ArtifactViewerWorkspace } from './layout/ArtifactViewerWorkspace'
export { CommentGutterOverlayV2, type CommentGutterItemInfoV2 } from './overlay/CommentGutterOverlayV2'
export { CommentRangeRailOverlayV2 } from './overlay/CommentRangeRailOverlayV2'
export { CommentApproximateMarkerOverlayV2 } from './overlay/CommentApproximateMarkerOverlayV2'
export { ArtifactOutline } from './toc/ArtifactOutline'
export { buildNavigableBlocks, type NavigableBlock } from './viewer/build-navigable-blocks'
export {
	setCommentHighlightProjection,
	setPendingHighlight,
	type CommentHighlightRange,
} from './viewer/CommentHighlightExtension'
export { MarkdownViewerV2 } from './viewer/MarkdownViewerV2'
export { RawArtifactView } from './viewer/RawArtifactView'
export { ArtifactViewerDisplay } from './viewer/ArtifactViewerDisplay'
export { useMarkdownViewerV2Editor } from './viewer/useMarkdownViewerV2Editor'
// Narrow editor seam consumed by app compositions (heading extraction, navigation,
// keyboard focus) without taking a direct TipTap dependency.
export type { Editor } from '@tiptap/react'
// Document-node seam for the pure anchor/thread adapters in app compositions.
export type { Node as ProseMirrorNode } from '@tiptap/pm/model'
