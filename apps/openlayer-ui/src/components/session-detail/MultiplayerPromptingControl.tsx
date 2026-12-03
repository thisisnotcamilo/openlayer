import { useAuth } from '@openlayer/auth-client/react'
import { Access, hasAccess, taskAccess } from '@openlayer/db/authz'
import { Button } from '@openlayer/ui/components/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@openlayer/ui/components/dialog'
import { MultiplayerPromptingEnableDialog } from '@openlayer/ui/components/multiplayer-prompting-enable-dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import { useMutation } from '@tanstack/react-query'
import { Users, UserX } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { toast } from 'sonner'

import type { UpdateMultiplayerPromptingParams } from '@/actions/multiplayer-prompting'
import { HotkeyScopeBoundary } from '@/components/HotkeyScopeBoundary'
import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'
import { useTaskGrants } from '@/hooks/live-queries/useTaskGrants'
import type { SessionDetailSession } from '@/hooks/session-detail/useSessionDetailData'
import { useSettingsStore, type MultiplayerPromptingDuration } from '@/hooks/stores/settingsStore'
import { useMultiplayerPromptingActions } from '@/hooks/useMultiplayerPromptingActions'
import {
	formatMultiplayerPromptingCountdown,
	isMultiplayerPromptingActive,
	useMultiplayerPromptingNow,
} from '@/hooks/useMultiplayerPromptingNow'
import { useOrgMembers } from '@/hooks/useOrgMembers'
import { useUserInfo } from '@/hooks/useUserInfo'
import { logger } from '@/lib/logger'
import { useOpenlayerApi } from '@/orpc/client'

import { MultiplayerPromptingDialog } from './MultiplayerPromptingDialog'
import { MultiplayerPromptingStatus } from './MultiplayerPromptingStatus'
import { useMultiplayerPresence } from './response-editor-presence-context'

type SaveMultiplayerPromptingInput = {
	userIds: string[]
	duration: MultiplayerPromptingDuration
}

type SaveMultiplayerPromptingMutationVariables = {
	request: UpdateMultiplayerPromptingParams
	duration: MultiplayerPromptingDuration
}

function reportMultiplayerPromptingMutationError(
	error: unknown,
	message: string,
	errorType: string,
	sessionId: string,
) {
	toast.error(message)
	logger.error(error instanceof Error ? error : new Error(String(error)), { error_type: errorType, sessionId })
}

export interface MultiplayerPromptingControlProps {
	isOwner: boolean
	session: SessionDetailSession
	open: boolean
	onOpenChange: (open: boolean) => void
}

export function MultiplayerPromptingControl({
	isOwner,
	session,
	open,
	onOpenChange,
}: MultiplayerPromptingControlProps) {
	const { administers: isAdmin } = useAuth()
	const { userId } = useUserInfo()
	// A session's resource owner is its task's owner, who may end invitations an issuer can no longer revoke.
	const isTaskOwner = userId !== undefined && session.resource_owner_user_id === userId
	const [endConfirmOpen, setEndConfirmOpen] = useState(false)
	const { client } = useOpenlayerApi()
	const multiplayerPromptingEnabled = useSettingsStore((state) => state.orgSettings.multiplayerPromptingEnabled)
	const multiplayerActions = useMultiplayerPromptingActions()
	const { membersMap } = useOrgMembers()
	const now = useMultiplayerPromptingNow(session.multiplayer_prompting_expires_at)
	const lastDuration = useSettingsStore((state) => state.multiplayerPromptingLastDuration)
	const setLastDuration = useSettingsStore((state) => state.setMultiplayerPromptingLastDuration)
	const roster = session.multiplayer_prompting_user_ids ?? []
	const active = isMultiplayerPromptingActive(
		roster,
		session.multiplayer_prompting_started_at,
		session.multiplayer_prompting_expires_at,
		now,
	)
	const countdown = formatMultiplayerPromptingCountdown(session.multiplayer_prompting_expires_at, now)
	const { organizationAcl, userAcls } = useTaskGrants(session.task_id)
	// The server only accepts invitees who can already prompt the task.
	const members = [...membersMap.values()].filter((member) => {
		if (member.id === session.created_by) return false
		const userGrant = userAcls?.find((acl) => acl.subject_user_id === member.id)?.permission_level
		const access = taskAccess(member.id, session, [userGrant, organizationAcl?.permission_level])
		return hasAccess(access, Access.prompt)
	})
	const participants = roster.map((id) => membersMap.get(id) ?? { id, email: '' })
	const presenceProps = useMultiplayerPresence(session.created_by, roster, membersMap)

	const enableMutation = useMutation({
		mutationFn: () => client.auth.admin.organizations.settings.set({ multiplayerPromptingEnabled: true }),
		onSuccess: () => {
			useSettingsStore.setState((state) => ({
				orgSettings: { ...state.orgSettings, multiplayerPromptingEnabled: true },
			}))
			onOpenChange(false)
			toast.success('Multiplayer prompting enabled for your organization')
		},
		onError: (error) => {
			reportMultiplayerPromptingMutationError(
				error,
				'Could not enable multiplayer prompting',
				'multiplayer_prompting_enable_failed',
				session.id,
			)
		},
	})

	const saveMutation = useMutation({
		mutationFn: ({ request }: SaveMultiplayerPromptingMutationVariables) => multiplayerActions.update(request),
		onSuccess: (_response, { duration }) => {
			setLastDuration(duration)
			onOpenChange(false)
			toast.success(active ? 'Multiplayer prompting updated' : 'Prompt access granted')
		},
		onError: (error) => {
			reportMultiplayerPromptingMutationError(
				error,
				'Could not update multiplayer prompting',
				'multiplayer_prompting_update_failed',
				session.id,
			)
		},
	})

	const endMutation = useMutation({
		mutationFn: () => multiplayerActions.update({ sessionId: session.id, settings: { enabled: false } }),
		onSuccess: () => {
			onOpenChange(false)
			setEndConfirmOpen(false)
			toast.success('Sharing ended')
		},
		onError: (error) => {
			reportMultiplayerPromptingMutationError(
				error,
				'Could not end sharing. Teammates can still prompt this session.',
				'multiplayer_prompting_end_failed',
				session.id,
			)
		},
	})
	const isPending = enableMutation.isPending || saveMutation.isPending || endMutation.isPending
	const handleSave = ({ userIds, duration }: SaveMultiplayerPromptingInput) => {
		const currentRosterUserIds = new Set(roster)
		const selectedUserIds = new Set(userIds)
		const addUserIds = userIds.filter((id) => !currentRosterUserIds.has(id))
		const removeUserIds = roster.filter((id) => !selectedUserIds.has(id))
		saveMutation.mutate({
			request: {
				sessionId: session.id,
				settings: {
					enabled: true,
					addUserIds: addUserIds.length > 0 ? addUserIds : undefined,
					removeUserIds: removeUserIds.length > 0 ? removeUserIds : undefined,
					duration,
				},
			},
			duration,
		})
	}
	const handleEnd = () => endMutation.mutate()
	const handleEnable = () => enableMutation.mutate()

	if (!session.task_id || (!isOwner && !active)) return null

	if (!isOwner) {
		const status = (
			<MultiplayerPromptingStatus
				participants={participants}
				{...presenceProps}
				countdown={countdown}
				isOwner={false}
			/>
		)
		if (!isTaskOwner) return status
		return (
			<>
				{status}
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							className="h-7 px-2"
							onClick={() => setEndConfirmOpen(true)}
							aria-label="End sharing"
						>
							<UserX className="size-4" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>End sharing</TooltipContent>
				</Tooltip>
				<Dialog open={endConfirmOpen} onOpenChange={setEndConfirmOpen}>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>End sharing?</DialogTitle>
							<DialogDescription>
								Teammates invited to prompt this session lose access now. Only the session owner can
								share it again.
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<Button variant="outline" size="sm" onClick={() => setEndConfirmOpen(false)}>
								Cancel
							</Button>
							<Button variant="destructive" size="sm" onClick={handleEnd} disabled={isPending}>
								{endMutation.isPending ? 'Ending…' : 'End sharing'}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			</>
		)
	}

	let dialog: ReactNode
	if (multiplayerPromptingEnabled) {
		dialog = (
			<HotkeyScopeBoundary
				scope={HOTKEY_SCOPES.MULTIPLAYER_PROMPTING_DIALOG}
				isActive={open}
				rootScopeDisabled
				componentName="MultiplayerPromptingDialog"
			>
				<MultiplayerPromptingDialog
					key={`${open}-${roster.join(',')}`}
					open={open}
					onOpenChange={onOpenChange}
					members={members}
					currentUserIds={active ? roster : []}
					activeLabel={active ? `${countdown} left` : undefined}
					initialDuration={lastDuration}
					isPending={isPending}
					onSave={handleSave}
					onEnd={handleEnd}
				/>
			</HotkeyScopeBoundary>
		)
	} else if (isAdmin) {
		dialog = (
			<HotkeyScopeBoundary
				scope={HOTKEY_SCOPES.MULTIPLAYER_PROMPTING_DIALOG}
				isActive={open}
				rootScopeDisabled
				componentName="MultiplayerPromptingEnableDialog"
			>
				<MultiplayerPromptingEnableDialog
					open={open}
					onOpenChange={onOpenChange}
					onConfirm={handleEnable}
					isPending={isPending}
					hotkeyScope={HOTKEY_SCOPES.MULTIPLAYER_PROMPTING_DIALOG}
				/>
			</HotkeyScopeBoundary>
		)
	} else {
		dialog = (
			<Dialog open={open} onOpenChange={onOpenChange}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Multiplayer prompting</DialogTitle>
						<DialogDescription>
							Multiplayer prompting is disabled for your organization. Ask an organization admin to enable
							it.
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button onClick={() => onOpenChange(false)}>Close</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		)
	}

	return (
		<>
			{active ? (
				<MultiplayerPromptingStatus
					participants={participants}
					{...presenceProps}
					countdown={countdown}
					isOwner
					onManage={() => onOpenChange(true)}
				/>
			) : (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="ghost"
							size="sm"
							className="h-7 px-2"
							onClick={() => onOpenChange(true)}
							aria-label="Multiplayer prompting"
						>
							<Users className="size-4" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>multiplayer prompting</TooltipContent>
				</Tooltip>
			)}

			{dialog}
		</>
	)
}
