import { InvitationForm, type CreateInvitationInput } from '@openlayer/ui/administration/InvitationForm'
import { InvitationSetupLink } from '@openlayer/ui/administration/InvitationSetupLink'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@openlayer/ui/components/dialog'
import { isDefinedError } from '@orpc/client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'

import { HotkeyScopeBoundary } from '@/components/HotkeyScopeBoundary'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { logger } from '@/lib/logger'
import { useOpenlayerApi } from '@/orpc/client'

interface InvitationDialogProps {
	open: boolean
	onOpenChange: (open: boolean) => void
}

export function InvitationDialog({ open, onOpenChange }: InvitationDialogProps) {
	const { queryClient: api, authScope } = useOpenlayerApi()
	const cache = useQueryClient()
	const [errorMessage, setErrorMessage] = useState<string | null>(null)
	const [setupLink, setSetupLink] = useState<string | null>(null)
	const [openInvitation, setOpenInvitation] = useState<{ id: string; email: string } | null>(null)
	const scope = authScope
	const invitationsKey = [...api.auth.admin.invitations.list.key(), scope]

	const create = useMutation(
		api.auth.admin.invitations.create.mutationOptions({
			onSuccess: async (result) => {
				await cache.invalidateQueries({ queryKey: invitationsKey })
				if (scope.userId === authScope.userId) {
					if (result.setupLink !== null) {
						setSetupLink(result.setupLink)
						return
					}
					toast.success('Invitation created. It will appear for them when they sign in.')
					onOpenChange(false)
				}
			},
			onError: async (error, input) => {
				if (isDefinedError(error) && (error.code === 'ALREADY_INVITED' || error.code === 'ALREADY_A_MEMBER')) {
					setErrorMessage(error.data.message)
					if (error.code === 'ALREADY_INVITED')
						setOpenInvitation({ id: error.data.invitationId, email: input.email })
					return
				}
				logger.error(error, { action: 'create_native_invitation' })
				setErrorMessage(error.message || 'Could not create invitation')
			},
		}),
	)

	const reissue = useMutation(
		api.auth.admin.invitations.reissueSetupLink.mutationOptions({
			onSuccess: (result) => {
				setOpenInvitation(null)
				setErrorMessage(null)
				setSetupLink(result.setupLink)
			},
			onError: (error) => {
				setOpenInvitation(null)
				if (
					isDefinedError(error) &&
					(error.code === 'SETUP_LINK_UNAVAILABLE' ||
						error.code === 'INVITATION_EXPIRED' ||
						error.code === 'INVITATION_NOT_FOUND')
				) {
					setErrorMessage(error.data.message)
					return
				}
				logger.error(error, { action: 'reissue_invitation_setup_link' })
				setErrorMessage(error.message || 'Could not create a new setup link')
			},
		}),
	)

	const submit = (input: CreateInvitationInput) => {
		setErrorMessage(null)
		setOpenInvitation(null)
		create.mutate(input)
	}

	return (
		<HotkeyScopeBoundary
			scope={HOTKEY_SCOPES.ADMIN_INVITATION_DIALOG}
			isActive={open}
			rootScopeDisabled
			componentName="AdminInvitationDialog"
		>
			<Dialog open={open} onOpenChange={onOpenChange}>
				<DialogContent onEscapeKeyDown={(event) => event.stopPropagation()}>
					<DialogHeader>
						<DialogTitle>Create invitation</DialogTitle>
						<DialogDescription>Invite a new user to join your organization.</DialogDescription>
					</DialogHeader>
					{setupLink === null ? (
						<InvitationForm
							isPending={create.isPending}
							errorMessage={errorMessage}
							reissueSetupLink={
								openInvitation && {
									email: openInvitation.email,
									isPending: reissue.isPending,
									onReissue: () => reissue.mutate({ invitationId: openInvitation.id }),
								}
							}
							onSubmit={submit}
						/>
					) : (
						<InvitationSetupLink setupLink={setupLink} />
					)}
				</DialogContent>
			</Dialog>
		</HotkeyScopeBoundary>
	)
}
