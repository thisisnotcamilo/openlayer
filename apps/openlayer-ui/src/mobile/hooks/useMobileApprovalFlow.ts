import type { PermissionUpdate } from '@openlayer/db/zodschemas/permission-update'
import type { ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'

import { useApprovalStore } from '@/hooks/stores/approvalStore'
import { useApprovalActions } from '@/hooks/useApprovalActions'

interface UseMobileApprovalFlowArgs {
	events: ConversationEvent[]
}

export function useMobileApprovalFlow({ events }: UseMobileApprovalFlowArgs) {
	const [approvingApprovalId, setApprovingApprovalId] = useState<string | null>(null)
	const denyingApproval = useApprovalStore((s) => s.denyingApproval)
	const { approve, approveWithSuggestions, deny } = useApprovalActions()

	const handleApprove = useCallback(
		async (approvalId: string) => {
			setApprovingApprovalId(approvalId)
			try {
				await approve(approvalId)
			} catch {
				toast.error('Could not approve the tool call. The agent is still waiting.')
			} finally {
				setApprovingApprovalId((current) => (current === approvalId ? null : current))
			}
		},
		[approve],
	)

	const handleApproveWithSuggestions = useCallback(
		async (approvalId: string, appliedSuggestions: PermissionUpdate[]) => {
			setApprovingApprovalId(approvalId)
			try {
				await approveWithSuggestions(approvalId, appliedSuggestions)
			} catch {
				toast.error('Could not approve the tool call. The agent is still waiting.')
			} finally {
				setApprovingApprovalId((current) => (current === approvalId ? null : current))
			}
		},
		[approveWithSuggestions],
	)

	const handleStartDeny = useCallback(
		(approvalId: string) => {
			const event = events.find((e) => e.approvalId === approvalId)
			useApprovalStore.getState().startDeny(approvalId, event?.toolName || 'Unknown')
		},
		[events],
	)

	const handleDenyCancel = useCallback(() => {
		useApprovalStore.getState().cancelDeny()
	}, [])

	const handleDenySubmit = useCallback(
		async (message: string) => {
			const current = useApprovalStore.getState().denyingApproval
			if (!current) return
			const approvalId = current.id
			useApprovalStore.getState().cancelDeny()
			try {
				await deny(approvalId, message)
			} catch {
				toast.error('Could not deny the tool call. The agent is still waiting.')
			}
		},
		[deny],
	)

	return {
		approvingApprovalId,
		denyingApproval,
		handleApprove,
		handleDeny: handleStartDeny,
		handleApproveWithSuggestions,
		handleDenyCancel,
		handleDenySubmit,
	}
}
