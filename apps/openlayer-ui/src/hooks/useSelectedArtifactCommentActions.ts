import { formatAllThreadsForLlm, RESOLVED_COMMENTS_NOTE } from '@openlayer/ui/lib/comment-utils'
import { useParams } from '@tanstack/react-router'
import { useCallback, useMemo } from 'react'

import { useSessionInputStore } from '@/hooks/stores/sessionInputStore'
import { useCommentActions } from '@/hooks/useCommentActions'
import { useCommentBulkActionAccess } from '@/hooks/useCommentBulkActionAccess'
import { useOrgMembers } from '@/hooks/useOrgMembers'
import { useSelectedArtifactComments } from '@/hooks/useSelectedArtifactComments'

export interface SelectedArtifactCommentActionsResult {
	artifactFilename: string | null
	canSendAll: boolean
	unresolvedCount: number
	getFormattedComments: () => string | null
	getFormattedCommentsWithResolvedNote: () => string | null
	resolveAllComments: () => void
	sendAll: () => void
	sendAllAndResolve: () => void
}

export function useSelectedArtifactCommentActions(): SelectedArtifactCommentActionsResult {
	const { unresolvedThreads, artifactFilename, artifactId, taskId } = useSelectedArtifactComments()
	const appendToEditor = useSessionInputStore((s) => s.appendToEditor)
	const sessionId = useParams({ strict: false, select: (params) => params.sessionId })
	const { canSendToSession } = useCommentBulkActionAccess({ taskId, sessionId })
	const { membersMap } = useOrgMembers()
	const { resolveAllComments: resolveAllCommentsForArtifact } = useCommentActions()

	const userLookup = useMemo(() => {
		const map = new Map<string, { displayName?: string }>()
		for (const [id, member] of membersMap) {
			map.set(id, {
				displayName: [member.firstName, member.lastName].filter(Boolean).join(' ') || member.email,
			})
		}
		return map
	}, [membersMap])

	const getFormattedComments = useCallback(() => {
		if (unresolvedThreads.length === 0) return null
		return formatAllThreadsForLlm({
			threads: unresolvedThreads,
			artifactFilename: artifactFilename ?? undefined,
			userLookup,
		})
	}, [unresolvedThreads, artifactFilename, userLookup])

	const getFormattedCommentsWithResolvedNote = useCallback(() => {
		const formatted = getFormattedComments()
		if (!formatted) return null
		return formatted.replace('</comments>', `\n\n${RESOLVED_COMMENTS_NOTE}\n</comments>`)
	}, [getFormattedComments])

	const resolveAllComments = useCallback(() => {
		if (!artifactId || unresolvedThreads.length === 0) return
		resolveAllCommentsForArtifact(artifactId)
	}, [artifactId, unresolvedThreads.length, resolveAllCommentsForArtifact])

	const sendAll = useCallback(() => {
		const formatted = getFormattedComments()
		if (!formatted || !appendToEditor) return
		appendToEditor(formatted)
	}, [getFormattedComments, appendToEditor])

	const sendAllAndResolve = useCallback(() => {
		const formatted = getFormattedCommentsWithResolvedNote()
		if (!formatted || !appendToEditor) return
		appendToEditor(formatted)
		resolveAllComments()
	}, [getFormattedCommentsWithResolvedNote, appendToEditor, resolveAllComments])

	return {
		artifactFilename,
		canSendAll: canSendToSession && unresolvedThreads.length > 0,
		unresolvedCount: unresolvedThreads.length,
		getFormattedComments,
		getFormattedCommentsWithResolvedNote,
		resolveAllComments,
		sendAll,
		sendAllAndResolve,
	}
}
