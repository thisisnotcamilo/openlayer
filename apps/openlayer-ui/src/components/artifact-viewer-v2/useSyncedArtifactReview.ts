import { canResolveThread } from '@openlayer/db/authz'
import type { ArtifactComment } from '@openlayer/db/tables/artifact-comments'
import { eq, useLiveQuery } from '@tanstack/react-db'
import { useParams } from '@tanstack/react-router'
import { useMemo } from 'react'
import { toast } from 'sonner'

import type { ArtifactCommentsCollection } from '@/collections/electric/artifact-comments'
import { useArtifactDeliveryCapability } from '@/components/comment-delivery/useArtifactDeliveryCapability'
import { useSync, useSyncInternal } from '@/components/providers/SyncProvider'
import { useOrgMembers } from '@/hooks/useOrgMembers'
import { useTaskPermissions } from '@/hooks/useTaskPermissions'
import { useUserInfo } from '@/hooks/useUserInfo'
import { useOpenlayerApi } from '@/orpc/client'

import type { ArtifactReview } from './ArtifactViewerV2'
import { createArtifactCommentV2Actions } from './comments/commentActions'

export function useSyncedArtifactReview({
	artifactId,
	taskId,
	resourceOwnerUserId,
}: {
	artifactId: string
	taskId: string
	resourceOwnerUserId: string
}): ArtifactReview {
	const { client } = useOpenlayerApi()
	const { artifactCommentsCollection } = useSync()
	const { confirmTx } = useSyncInternal()
	const { userId } = useUserInfo()
	const { membersMap } = useOrgMembers()
	const sessionId = useParams({ strict: false, select: (params) => params.sessionId })
	const capability = useArtifactDeliveryCapability({ sessionId, taskId })
	const taskPermissions = useTaskPermissions({ id: taskId, resource_owner_user_id: resourceOwnerUserId }, userId)

	const persistence = useMemo(
		() =>
			createArtifactCommentV2Actions(
				artifactCommentsCollection as ArtifactCommentsCollection,
				{ comments: client.comments },
				confirmTx.artifactComments,
			),
		[artifactCommentsCollection, client, confirmTx.artifactComments],
	)

	const commentsQuery = useLiveQuery(
		(q) =>
			q
				.from({ comments: artifactCommentsCollection })
				.where(({ comments }) => eq(comments.artifact_id, artifactId)),
		[artifactCommentsCollection, artifactId],
	)
	const authors = useMemo(() => {
		const map = new Map<string, { displayName?: string; avatarUrl?: string }>()
		for (const [id, member] of membersMap) {
			map.set(id, {
				displayName: [member.firstName, member.lastName].filter(Boolean).join(' ') || member.email,
				avatarUrl: member.profilePictureUrl,
			})
		}
		return map
	}, [membersMap])

	const inspectGuestIdentity = async (commentId: string) => {
		try {
			const identity = await client.comments.publicCommentGuestIdentity({ commentId })
			toast.info(
				identity.email ? `${identity.name} · ${identity.email}` : `${identity.name} · Email not provided`,
			)
		} catch {
			toast.error('Could not load guest details. Try again.')
		}
	}

	return {
		rows: (commentsQuery.data ?? []) as ArtifactComment[],
		authors,
		commentsReady: commentsQuery.isReady,
		persistence: taskPermissions.canComment ? persistence : null,
		identity: { taskId, resourceOwnerUserId, userId },
		canModeratePublicComments: taskPermissions.canEditTask,
		canResolveThread: (rootAuthorUserId) =>
			!!userId && canResolveThread(taskPermissions.access, userId, rootAuthorUserId),
		onInspectGuestIdentity: (commentId) => void inspectGuestIdentity(commentId),
		delivery: {
			capability,
			resolveBatch: persistence.resolveBatch,
			canResolveAll: taskPermissions.canResolveAnyThread,
		},
	}
}
