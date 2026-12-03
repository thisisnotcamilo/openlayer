import type { PermissionUpdate } from '@openlayer/db/zodschemas/permission-update'
import type { ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import { useCallback } from 'react'
import { toast } from 'sonner'

import { useApprovalStore } from '@/hooks/stores/approvalStore'
import { useApprovalActions } from '@/hooks/useApprovalActions'

export function useEventRowApprovalHandlers(event: ConversationEvent | null) {
	const { approve, approveWithSuggestions, deny } = useApprovalActions()

	const approvingApprovalId = useApprovalStore((state) => state.approvingApprovalId)
	const denyingApproval = useApprovalStore((state) => state.denyingApproval)
	const denyFeedbackText = useApprovalStore((state) => state.denyFeedbackText)
	const setApprovingApprovalId = useApprovalStore((state) => state.setApprovingApprovalId)
	const startDeny = useApprovalStore((state) => state.startDeny)
	const cancelDeny = useApprovalStore((state) => state.cancelDeny)

	const handleApprove = useCallback(
		async (approvalId: string) => {
			setApprovingApprovalId(approvalId)
			try {
				await approve(approvalId)
			} catch {
				toast.error('Could not approve the tool call. The agent is still waiting.')
			} finally {
				setApprovingApprovalId(null)
			}
		},
		[approve, setApprovingApprovalId],
	)

	const handleApproveWithSuggestions = useCallback(
		async (approvalId: string, applied: PermissionUpdate[]) => {
			setApprovingApprovalId(approvalId)
			try {
				await approveWithSuggestions(approvalId, applied)
			} catch {
				toast.error('Could not approve the tool call. The agent is still waiting.')
			} finally {
				setApprovingApprovalId(null)
			}
		},
		[approveWithSuggestions, setApprovingApprovalId],
	)

	const handleDeny = useCallback(
		async (approvalId: string, reason: string) => {
			try {
				await deny(approvalId, reason)
			} catch {
				toast.error('Could not deny the tool call. The agent is still waiting.')
			} finally {
				cancelDeny()
			}
		},
		[cancelDeny, deny],
	)

	const handleStartDeny = useCallback(() => {
		if (!event?.approvalId) return
		startDeny(event.approvalId, event.toolName || 'Unknown')
	}, [event, startDeny])

	const handleSubmitDeny = useCallback(async () => {
		if (!denyingApproval || !denyFeedbackText?.trim()) return
		await handleDeny(denyingApproval.id, denyFeedbackText.trim())
	}, [denyingApproval, denyFeedbackText, handleDeny])

	return {
		approvingApprovalId,
		denyingApproval,
		denyFeedbackText,
		cancelDeny,
		handleApprove,
		handleApproveWithSuggestions,
		handleDeny,
		handleStartDeny,
		handleSubmitDeny,
	}
}
