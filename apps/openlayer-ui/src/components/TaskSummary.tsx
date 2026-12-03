import { useAuth } from '@openlayer/auth-client/react'
import { deriveWorkspaceView, type WorkspaceView } from '@openlayer/db/utils/workspace-view'
import type { WorkspaceSpec, WorkspaceState } from '@openlayer/schemas/effect/workspace'
import { Avatar, AvatarFallback, AvatarImage } from '@openlayer/ui/components/avatar'
import { Badge } from '@openlayer/ui/components/badge'
import { Button } from '@openlayer/ui/components/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@openlayer/ui/components/dropdown-menu'
import { Input } from '@openlayer/ui/components/input'
import { KeyboardShortcut } from '@openlayer/ui/components/keyboard-shortcut'
import { Tooltip, TooltipContent, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import { cn } from '@openlayer/ui/lib/utils'
import { useQuery } from '@tanstack/react-query'
import { useCopyToClipboard } from '@uidotdev/usehooks'
import {
	ArrowRight,
	Bell,
	BellOff,
	Check,
	Copy,
	Folder,
	FolderOpen,
	Link,
	Pencil,
	Share,
	SquareTerminal,
	Users,
	X,
} from 'lucide-react'
import { forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react'
import { toast } from 'sonner'

import { useSync } from '@/components/providers/SyncProvider'
import { useRecentDirectories } from '@/hooks/live-queries/useRecentDirectories'
import { useTaskGrants } from '@/hooks/live-queries/useTaskGrants'
import { useTaskWorkspaceView } from '@/hooks/live-queries/useTaskWorkspaceView'
import { useSettingsStore } from '@/hooks/stores/settingsStore'
import type { OrgMember } from '@/hooks/useOrgMembers'
import { useTaskActions } from '@/hooks/useTaskActions'
import { useTaskSettings } from '@/hooks/useTaskSettings'
import { openInEditor } from '@/integrations/desktop/editor'
import { logger } from '@/lib/logger'
import { openExternal } from '@/lib/url-opener'
import { taskWorkflowTypeLabel } from '@/modules/launcher-v3/launcher-v3-workflow'
import { useOpenlayerApi } from '@/orpc/client'
import { getNextStepButtonLabel } from '@/utils/next-step-labels'
import { copyTaskDeepLink } from '@/utils/sharing-links'

import { DirectorySearchInputWithFilesystem } from './DirectorySearchInputWithFilesystem'
import { PermissionsDialog } from './PermissionsDialog'

function getOrgMemberDisplay(member: OrgMember): { displayName: string; initials: string } {
	const displayName =
		[member.firstName, member.lastName].filter((part) => part !== undefined && part !== '').join(' ') ||
		member.email
	const initials =
		`${member.firstName?.[0] ?? ''}${member.lastName?.[0] ?? ''}`.toUpperCase() ||
		member.email[0]?.toUpperCase() ||
		'?'
	return { displayName, initials }
}

interface TaskSummaryTask {
	id: string
	name: string
	slug?: string | null
	default_working_directory: string | null
	ticket_id?: string | null
	ticket_url?: string | null
	resource_owner_user_id: string
	workflow_type?: string | null
	workspace_state: WorkspaceState | null
	workspace_spec: WorkspaceSpec | null
	auto_advance_questions_to_research: boolean
	auto_advance_research_to_design: boolean
	auto_advance_after_plan: boolean
	auto_advance_worktree_to_implementation: boolean
	auto_advance_implementation_to_pr: boolean
	slack_notifications_enabled: boolean
}

export interface TaskSummaryHandle {
	isEditing: boolean
	startEditName: () => void
	startEditDirectory: () => void
	focusDirectoryInput: () => void
}

export interface TaskSummaryPureProps {
	task: TaskSummaryTask
	workspaceView: WorkspaceView | null
	recentDirectories: string[]
	className?: string

	nextStepType: string | null
	nextStepLabelOverride?: string
	nextStepVariant?: 'loud-success-cta' | 'outline'
	hideActionsAndArtifacts: boolean
	workspaceSetupStatus?: 'ready' | 'setting_up' | 'needs_attention'

	isSharedWithOrg: boolean
	isOwner: boolean // Only owners can manage sharing
	onOpenPermissionsDialog: () => void

	showSlackNotificationControl: boolean
	slackNotificationsEnabled: boolean
	onToggleSlackNotifications: () => void

	isEditHidden: boolean
	/** Only the owner, or an admin changing nothing else, may rename a task. */
	isRenameHidden: boolean
	isCreateSessionHidden: boolean

	ownerDisplayName?: string
	ownerInitials?: string
	ownerProfilePictureUrl?: string
	participantMembers: readonly OrgMember[]
	onOpenOwnerReassignment?: () => void

	displayWorkingDirectory: string | null

	onSaveName: (name: string) => void
	onSaveDirectory: (directory: string) => void
	onCopyDirectory: () => void
	onOpenDirectory: () => void
	onWorkspaceFocus: () => void
	onToggleTerminal: (() => void) | null
	isTerminalOpen: boolean
	onCreateSession: () => void
	onProceedToNextStep: () => void
}

export const TaskSummaryPure = forwardRef<TaskSummaryHandle, TaskSummaryPureProps>(
	(
		{
			task,
			workspaceView,
			recentDirectories,
			className,
			nextStepType,
			nextStepLabelOverride,
			nextStepVariant,
			hideActionsAndArtifacts,
			workspaceSetupStatus,
			isSharedWithOrg,
			isOwner,
			onOpenPermissionsDialog,
			showSlackNotificationControl,
			slackNotificationsEnabled,
			onToggleSlackNotifications,
			isEditHidden,
			isRenameHidden,
			isCreateSessionHidden,
			ownerDisplayName,
			ownerInitials,
			ownerProfilePictureUrl,
			participantMembers,
			onOpenOwnerReassignment,
			displayWorkingDirectory,
			onSaveName,
			onSaveDirectory,
			onCopyDirectory,
			onOpenDirectory,
			onWorkspaceFocus,
			onToggleTerminal,
			isTerminalOpen,
			onCreateSession,
			onProceedToNextStep,
		},
		ref,
	) => {
		const [isEditingName, setIsEditingName] = useState(false)
		const [editNameValue, setEditNameValue] = useState('')

		const [isEditingDirectory, setIsEditingDirectory] = useState(false)
		const [editDirectoryValue, setEditDirectoryValue] = useState('')

		const directoryInputRef = useRef<HTMLInputElement>(null)

		const [isHoveringOpenDir, setIsHoveringOpenDir] = useState(false)

		const effectiveWorkingDirectory = displayWorkingDirectory

		const effectiveWorkspaceView =
			workspaceView ??
			deriveWorkspaceView({
				workspaceSpec: task.workspace_spec,
				legacyWorkspaceState: task.workspace_state,
			})
		const multiRepoWorkspaceView =
			effectiveWorkspaceView !== null && effectiveWorkspaceView.repos.length > 1 ? effectiveWorkspaceView : null
		const workspaceRootDisplay = multiRepoWorkspaceView
			? multiRepoWorkspaceView.workspaceBaseDirectory.endsWith('/')
				? multiRepoWorkspaceView.workspaceBaseDirectory
				: `${multiRepoWorkspaceView.workspaceBaseDirectory}/`
			: null

		const handleStartEditName = useCallback(() => {
			setEditNameValue(task.name)
			setIsEditingName(true)
		}, [task.name])

		const handleSaveName = useCallback(() => {
			if (editNameValue.trim() && editNameValue.trim() !== task.name) {
				onSaveName(editNameValue.trim())
			}
			setIsEditingName(false)
		}, [editNameValue, task.name, onSaveName])

		const handleCancelEditName = useCallback(() => {
			setIsEditingName(false)
			setEditNameValue('')
		}, [])

		const handleStartEditDirectory = useCallback(() => {
			setEditDirectoryValue(effectiveWorkingDirectory || '')
			setIsEditingDirectory(true)
			setTimeout(() => directoryInputRef.current?.focus(), 0)
		}, [effectiveWorkingDirectory])

		const handleSaveDirectory = useCallback(() => {
			if (editDirectoryValue.trim() && editDirectoryValue.trim() !== effectiveWorkingDirectory) {
				onSaveDirectory(editDirectoryValue.trim())
			}
			setIsEditingDirectory(false)
		}, [editDirectoryValue, effectiveWorkingDirectory, onSaveDirectory])

		const handleCancelEditDirectory = useCallback(() => {
			setIsEditingDirectory(false)
			setEditDirectoryValue('')
		}, [])

		useImperativeHandle(
			ref,
			() => ({
				isEditing: isEditingName || isEditingDirectory,
				startEditName: handleStartEditName,
				startEditDirectory: handleStartEditDirectory,
				focusDirectoryInput: () => directoryInputRef.current?.focus(),
			}),
			[isEditingName, isEditingDirectory, handleStartEditName, handleStartEditDirectory],
		)

		const workflowBadge = task.workflow_type ? taskWorkflowTypeLabel(task.workflow_type) : null

		return (
			<div className={cn('flex gap-6 min-w-0 font-mono', className)}>
				<div className="flex flex-col gap-4 min-w-0 w-full">
					<div>
						<div className="flex items-center gap-2 mb-1">
							<label className="text-xs font-medium text-muted-foreground uppercase tracking-wider leading-4">
								Task Name
							</label>
							{workflowBadge && (
								<Badge variant="outline" className="text-[10px] py-0 px-1.5 leading-4">
									{workflowBadge}
								</Badge>
							)}
							{isSharedWithOrg && (
								<Badge
									variant="outline"
									className="text-[10px] py-0 px-1.5 leading-4"
									style={{
										borderColor: 'color-mix(in srgb, var(--terminal-accent) 50%, transparent)',
										backgroundColor: 'color-mix(in srgb, var(--terminal-accent) 10%, transparent)',
										color: 'var(--terminal-accent)',
									}}
								>
									Shared with team
								</Badge>
							)}
							{!isOwner && isEditHidden && (
								<Badge variant="outline" className="text-[10px] py-0 px-1.5 leading-4">
									READ-ONLY
								</Badge>
							)}
							{task.ticket_id &&
								(task.ticket_url ? (
									<Button
										variant="outline"
										size="sm"
										className="h-5 px-1.5 text-[10px] font-mono"
										onClick={() => openExternal(task.ticket_url ?? '')}
									>
										{task.ticket_id}
									</Button>
								) : (
									<Button
										variant="outline"
										size="sm"
										className="h-5 px-1.5 text-[10px] font-mono pointer-events-none"
									>
										{task.ticket_id}
									</Button>
								))}
						</div>
						{isEditingName ? (
							<div className="flex items-center gap-2">
								<Input
									value={editNameValue}
									onChange={(e) => setEditNameValue(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === 'Enter') handleSaveName()
										else if (e.key === 'Escape') {
											e.stopPropagation()
											handleCancelEditName()
										}
									}}
									autoFocus
									className="text-sm font-mono"
									style={{
										width: `${Math.max(20, editNameValue.length) * 0.6 + 4}em`,
										minWidth: '12em',
										maxWidth: '50em',
									}}
								/>
								<Button size="icon" variant="ghost" aria-label="Save name" onClick={handleSaveName}>
									<Check className="h-4 w-4" />
								</Button>
								<Button
									size="icon"
									variant="ghost"
									aria-label="Cancel editing name"
									onClick={handleCancelEditName}
								>
									<X className="h-4 w-4" />
								</Button>
							</div>
						) : (
							<div className="flex items-center gap-2 text-sm font-mono min-w-0">
								<Tooltip>
									<TooltipTrigger asChild>
										<span className="truncate">{task.name}</span>
									</TooltipTrigger>
									<TooltipContent className="max-w-[600px]">{task.name}</TooltipContent>
								</Tooltip>
								{!isRenameHidden && (
									<Tooltip>
										<TooltipTrigger asChild>
											<Button
												variant="ghost"
												size="icon"
												onClick={handleStartEditName}
												className="h-6 w-6"
												aria-label="Rename task"
											>
												<Pencil className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
											</Button>
										</TooltipTrigger>
										<TooltipContent>
											<span className="flex items-center gap-1.5">
												Rename <KeyboardShortcut>⇧+R</KeyboardShortcut>
											</span>
										</TooltipContent>
									</Tooltip>
								)}
								{(isSharedWithOrg || isOwner) && (
									<DropdownMenu>
										<DropdownMenuTrigger asChild>
											<Button
												variant="ghost"
												size="icon"
												className="h-6 w-6"
												aria-label="Task actions"
											>
												<Share className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
											</Button>
										</DropdownMenuTrigger>
										<DropdownMenuContent align="start">
											{isSharedWithOrg && (
												<DropdownMenuItem
													className="group cursor-pointer"
													onClick={async () => {
														await copyTaskDeepLink(task.id)
													}}
												>
													<Link className="h-4 w-4 mr-2 group-hover:text-background group-focus:text-accent-foreground" />
													<span className="group-hover:text-background">
														Copy task deep link
													</span>
												</DropdownMenuItem>
											)}
											{isOwner && onOpenPermissionsDialog && (
												<>
													{isSharedWithOrg && <DropdownMenuSeparator />}
													<DropdownMenuItem onClick={onOpenPermissionsDialog}>
														Manage permissions
													</DropdownMenuItem>
												</>
											)}
										</DropdownMenuContent>
									</DropdownMenu>
								)}
								{showSlackNotificationControl && (
									<DropdownMenu>
										<Tooltip>
											<TooltipTrigger asChild>
												<DropdownMenuTrigger asChild>
													<Button
														variant="ghost"
														size="icon"
														className="h-6 w-6"
														aria-label="Slack notifications"
													>
														{slackNotificationsEnabled ? (
															<Bell className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
														) : (
															<BellOff className="h-3.5 w-3.5 text-muted-foreground hover:text-accent transition-colors" />
														)}
													</Button>
												</DropdownMenuTrigger>
											</TooltipTrigger>
											<TooltipContent>Notifications</TooltipContent>
										</Tooltip>
										<DropdownMenuContent align="start" className="w-auto">
											<DropdownMenuItem
												onClick={onToggleSlackNotifications}
												className="whitespace-nowrap"
											>
												{slackNotificationsEnabled
													? 'Turn Slack artifact notifications off'
													: 'Turn Slack artifact notifications on'}
											</DropdownMenuItem>
										</DropdownMenuContent>
									</DropdownMenu>
								)}
							</div>
						)}
					</div>

					<div className="flex flex-wrap items-start gap-x-8 gap-y-4">
						{ownerDisplayName && (
							<div>
								<label className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1 block">
									Owner
								</label>
								<button
									type="button"
									onClick={onOpenOwnerReassignment}
									disabled={!onOpenOwnerReassignment}
									className={cn(
										'flex items-center gap-2 text-sm font-mono text-muted-foreground',
										onOpenOwnerReassignment && 'cursor-pointer transition-colors hover:text-accent',
									)}
									aria-label={
										onOpenOwnerReassignment ? `Reassign owner ${ownerDisplayName}` : undefined
									}
								>
									<Avatar className="h-5 w-5 shrink-0">
										<AvatarImage src={ownerProfilePictureUrl ?? ''} alt={ownerDisplayName} />
										<AvatarFallback className="text-[10px]">{ownerInitials}</AvatarFallback>
									</Avatar>
									<span>{ownerDisplayName}</span>
									{onOpenOwnerReassignment && <Pencil className="h-3.5 w-3.5 text-accent" />}
								</button>
							</div>
						)}
						{participantMembers.length > 0 && (
							<div>
								<label className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1 block">
									Collaborators
								</label>
								<div className="flex items-center gap-2 text-sm text-muted-foreground">
									<Users className="h-4 w-4 shrink-0" />
									<div className="flex -space-x-2" aria-label="Collaborators">
										{participantMembers.map((member) => {
											const display = getOrgMemberDisplay(member)
											return (
												<Tooltip key={member.id}>
													<TooltipTrigger asChild>
														<Avatar className="h-6 w-6 ring-2 ring-background">
															<AvatarImage
																src={member.profilePictureUrl ?? ''}
																alt={display.displayName}
															/>
															<AvatarFallback className="text-[9px]">
																{display.initials}
															</AvatarFallback>
														</Avatar>
													</TooltipTrigger>
													<TooltipContent>{display.displayName}</TooltipContent>
												</Tooltip>
											)
										})}
									</div>
								</div>
							</div>
						)}
					</div>

					{multiRepoWorkspaceView && (
						<div>
							<div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
								<span>Workspace Root · {multiRepoWorkspaceView.repos.length} repos</span>
								{workspaceSetupStatus && (
									<span
										className={`inline-flex items-center gap-1 border-l border-border pl-2 text-[10px] tracking-[0.08em] ${
											workspaceSetupStatus === 'ready'
												? 'text-[var(--terminal-success)]'
												: workspaceSetupStatus === 'needs_attention'
													? 'text-destructive'
													: 'text-[var(--terminal-warning)]'
										}`}
									>
										<span className="size-1.5 bg-current" />
										{workspaceSetupStatus === 'ready'
											? 'Ready'
											: workspaceSetupStatus === 'needs_attention'
												? 'Needs attention'
												: 'Setting up'}
									</span>
								)}
							</div>
							<Tooltip>
								<TooltipTrigger asChild>
									<button
										type="button"
										onClick={onWorkspaceFocus}
										className="flex max-w-full min-w-0 cursor-pointer items-center gap-2 text-sm font-mono text-muted-foreground transition-colors hover:text-[var(--terminal-accent)]"
										aria-label="View workspace repos"
									>
										<Folder className="h-4 w-4 shrink-0" />
										<span className="truncate">{workspaceRootDisplay}</span>
									</button>
								</TooltipTrigger>
								<TooltipContent>View workspace repos</TooltipContent>
							</Tooltip>
						</div>
					)}

					{!isEditHidden && (
						<div>
							<div className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-1">
								Default directory
							</div>
							{isEditingDirectory ? (
								<div
									className="flex items-center gap-2"
									onKeyDown={(e) => {
										// Handle ESC at container level to cancel editing
										// (DirectorySearchInputWithFilesystem handles ESC for its dropdown)
										if (e.key === 'Escape') {
											e.stopPropagation()
											handleCancelEditDirectory()
										}
									}}
								>
									<DirectorySearchInputWithFilesystem
										ref={directoryInputRef}
										value={editDirectoryValue}
										onChange={setEditDirectoryValue}
										onConfirm={handleSaveDirectory}
										recentDirectories={recentDirectories}
										placeholder="/path/to/directory"
										className="w-full font-mono text-sm"
										style={{
											width: `${Math.max(20, editDirectoryValue.length) * 0.6 + 4}em`,
											minWidth: '12em',
											maxWidth: '50em',
										}}
									/>
									<Button
										size="icon"
										variant="ghost"
										aria-label="Save directory"
										onClick={handleSaveDirectory}
									>
										<Check className="h-4 w-4" />
									</Button>
									<Button
										size="icon"
										variant="ghost"
										aria-label="Cancel editing directory"
										onClick={handleCancelEditDirectory}
									>
										<X className="h-4 w-4" />
									</Button>
								</div>
							) : (
								<div className="flex items-center gap-2 text-sm font-mono text-muted-foreground">
									<FolderOpen className="h-4 w-4" />
									<span>{effectiveWorkingDirectory || 'Not set'}</span>
									<Tooltip>
										<TooltipTrigger asChild>
											<Button
												variant="ghost"
												size="icon"
												onClick={handleStartEditDirectory}
												className="h-6 w-6"
												aria-label="Edit directory"
											>
												<Pencil className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
											</Button>
										</TooltipTrigger>
										<TooltipContent>
											<span className="flex items-center gap-1.5">
												Edit directory <KeyboardShortcut>⇧+D</KeyboardShortcut>
											</span>
										</TooltipContent>
									</Tooltip>
									{effectiveWorkingDirectory && (
										<>
											<Tooltip>
												<TooltipTrigger asChild>
													<Button
														variant="ghost"
														size="icon"
														onClick={onCopyDirectory}
														className="h-6 w-6"
														aria-label="Copy directory"
													>
														<Copy className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
													</Button>
												</TooltipTrigger>
												<TooltipContent>Copy directory</TooltipContent>
											</Tooltip>
											<Tooltip>
												<TooltipTrigger asChild>
													<Button
														variant="ghost"
														size="icon"
														onClick={onOpenDirectory}
														className="h-6 w-6"
														aria-label="Open in editor"
														onMouseEnter={() => setIsHoveringOpenDir(true)}
														onMouseLeave={() => setIsHoveringOpenDir(false)}
													>
														{isHoveringOpenDir ? (
															<FolderOpen className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
														) : (
															<Folder className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
														)}
													</Button>
												</TooltipTrigger>
												<TooltipContent>
													<span className="flex items-center gap-1.5">
														Open in editor <KeyboardShortcut>⌘+⇧+O</KeyboardShortcut>
													</span>
												</TooltipContent>
											</Tooltip>
											{onToggleTerminal && (
												<Tooltip>
													<TooltipTrigger asChild>
														<Button
															variant="ghost"
															size="icon"
															onClick={onToggleTerminal}
															className="h-6 w-6"
															aria-label="Toggle terminal"
														>
															<SquareTerminal className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
														</Button>
													</TooltipTrigger>
													<TooltipContent>
														<span className="flex items-center gap-1.5">
															{isTerminalOpen ? 'Close' : 'Open'} terminal{' '}
															<KeyboardShortcut>⌘+J</KeyboardShortcut>
														</span>
													</TooltipContent>
												</Tooltip>
											)}
										</>
									)}
								</div>
							)}
						</div>
					)}

					{!hideActionsAndArtifacts && (
						<div className="flex flex-wrap gap-3">
							{!isCreateSessionHidden && (
								<Button onClick={onCreateSession}>
									Create Session
									<kbd className="ml-2 px-1.5 py-0.5 text-xs font-mono border rounded bg-muted">
										C
									</kbd>
								</Button>
							)}
							{workspaceSetupStatus && multiRepoWorkspaceView && (
								<Button variant="secondary" onClick={onWorkspaceFocus}>
									View Workspace
									<ArrowRight className="ml-1 h-4 w-4" />
								</Button>
							)}
							{!isCreateSessionHidden && nextStepType && (
								<Button variant={nextStepVariant ?? 'loud-success-cta'} onClick={onProceedToNextStep}>
									{nextStepLabelOverride ?? getNextStepButtonLabel(nextStepType)}
									<ArrowRight className="h-4 w-4 ml-1" />
									<KeyboardShortcut size="xs" className="ml-1">
										⌘+Shift+Enter
									</KeyboardShortcut>
								</Button>
							)}
						</div>
					)}
				</div>
			</div>
		)
	},
)

TaskSummaryPure.displayName = 'TaskSummaryPure'

export interface TaskSummaryProps {
	task: TaskSummaryTask
	hostId: string | null
	nextStepType: string | null
	nextStepLabelOverride?: string
	nextStepVariant?: 'loud-success-cta' | 'outline'
	hideActionsAndArtifacts: boolean
	workspaceSetupStatus?: 'ready' | 'setting_up' | 'needs_attention'
	className?: string
	onCreateSession: () => void
	onProceedToNextStep: () => void
	onWorkspaceFocus: () => void
	onToggleTerminal: (() => void) | null
	isTerminalOpen: boolean
	resourceOwnerUserId: string
	isEditHidden: boolean
	/** Only the owner, or an admin changing nothing else, may rename a task. */
	isRenameHidden: boolean
	isCreateSessionHidden: boolean
	ownerDisplayName?: string
	ownerInitials?: string
	ownerProfilePictureUrl?: string
	participantMembers: readonly OrgMember[]
	onOpenOwnerReassignment?: () => void
}

export const TaskSummary = forwardRef<TaskSummaryHandle, TaskSummaryProps>(
	(
		{
			task,
			hostId,
			nextStepType,
			nextStepLabelOverride,
			nextStepVariant,
			hideActionsAndArtifacts,
			workspaceSetupStatus,
			className,
			onCreateSession,
			onProceedToNextStep,
			onWorkspaceFocus,
			onToggleTerminal,
			isTerminalOpen,
			resourceOwnerUserId,
			isEditHidden,
			isRenameHidden,
			isCreateSessionHidden,
			ownerDisplayName,
			ownerInitials,
			ownerProfilePictureUrl,
			participantMembers,
			onOpenOwnerReassignment,
		},
		ref,
	) => {
		const { tasksCollection, taskUserSettingsCollection } = useSync()
		const { client, queryClient } = useOpenlayerApi()
		const [, copyToClipboard] = useCopyToClipboard()
		const { user } = useAuth()
		const [permissionsDialogOpen, setPermissionsDialogOpen] = useState(false)

		const workspaceView = useTaskWorkspaceView(task, hostId)

		const recentDirectories = useRecentDirectories(hostId ?? undefined, user?.id)

		const isOwner = resourceOwnerUserId != null && resourceOwnerUserId === user?.id
		// Only show "shared with org" when we have actual ACL data (owners can see their own ACL records).
		// Non-owners may not have ACL records synced, so we don't show the badge for them.
		const isSharedWithOrg = useTaskGrants(task.id).organizationAcl !== undefined

		const { settings, updateDefaultWorkingDirectory, updateSlackNotificationsEnabled, userWorkingDirectory } =
			useTaskSettings({
				task,
				userId: user?.id,
				taskUserSettingsCollection,
				tasksCollection,
				api: { tasks: client.tasks },
			})

		// Slack task-owner notification control: only the owner manages it, and only when the org has
		// Slack connected. Org-wide automations ignore this preference; it gates owner-filtered ones.
		const { data: slackStatus } = useQuery(
			queryClient.integrations.slack.getStatus.queryOptions({
				input: {},
				enabled: isOwner,
				refetchInterval: 60_000,
				staleTime: 30_000,
			}),
		)
		const showSlackNotificationControl = isOwner && (slackStatus?.connected ?? false)

		const handleToggleSlackNotifications = useCallback(() => {
			const transaction = updateSlackNotificationsEnabled({
				taskId: task.id,
				slackNotificationsEnabled: !settings.slackNotificationsEnabled,
			})
			transaction.isPersisted.promise.catch((error) => {
				toast.error('Could not update Slack notifications', {
					description: 'The setting is back to what it was.',
				})
				logger.error(error, { action: 'updateSlackNotificationsEnabled', taskId: task.id })
			})
		}, [task.id, settings.slackNotificationsEnabled, updateSlackNotificationsEnabled])

		const localDefaultDirectory = useSettingsStore((s) => s.defaultDirectory)
		const effectiveWorkingDirectory = isOwner
			? task.default_working_directory
			: (userWorkingDirectory ?? localDefaultDirectory ?? null)

		const taskActions = useTaskActions()

		const handleSaveName = useCallback(
			(name: string) => {
				const transaction = taskActions.updateTaskName({
					taskId: task.id,
					name,
				})
				transaction.isPersisted.promise.catch((error) => {
					toast.error('Could not rename task', { description: 'The task keeps its previous name.' })
					logger.error(error, { action: 'updateTaskName', taskId: task.id })
				})
			},
			[task.id, taskActions],
		)

		const handleSaveDirectory = useCallback(
			(directory: string) => {
				const transaction = updateDefaultWorkingDirectory({
					taskId: task.id,
					defaultWorkingDirectory: directory,
				})
				transaction.isPersisted.promise.catch((error) => {
					toast.error('Could not change default directory', {
						description: 'The previous directory is kept.',
					})
					logger.error(error, { action: 'updateTaskDefaultWorkingDirectory', taskId: task.id })
				})
			},
			[task.id, updateDefaultWorkingDirectory],
		)

		const handleCopyDirectory = useCallback(() => {
			if (!effectiveWorkingDirectory) return
			void copyToClipboard(effectiveWorkingDirectory)
			toast.success('Copied to clipboard')
		}, [effectiveWorkingDirectory, copyToClipboard])

		const handleOpenDirectory = useCallback(async () => {
			if (!effectiveWorkingDirectory) return

			const editor = useSettingsStore.getState().defaultEditor
			try {
				await openInEditor({
					path: effectiveWorkingDirectory,
					editor: editor === 'system' ? null : editor,
				})
				toast.success('Opened in editor', {
					description: `Opening ${effectiveWorkingDirectory} in ${editor === 'system' ? 'default application' : editor}`,
				})
			} catch (error) {
				const errorMessage =
					typeof error === 'string' ? error : error instanceof Error ? error.message : 'Unknown error'

				if (errorMessage.includes('does not exist')) {
					toast.error('Directory not found', {
						description: 'The default working directory no longer exists',
					})
				} else if (errorMessage.includes('is not installed')) {
					toast.error('Editor not found', {
						description: `${editor} does not appear to be installed. Check Settings.`,
					})
				} else {
					toast.error('Could not open directory', {
						description: errorMessage,
					})
				}
			}
		}, [effectiveWorkingDirectory])

		return (
			<>
				<TaskSummaryPure
					ref={ref}
					task={task}
					workspaceView={workspaceView}
					recentDirectories={recentDirectories}
					nextStepType={nextStepType}
					nextStepLabelOverride={nextStepLabelOverride}
					nextStepVariant={nextStepVariant}
					hideActionsAndArtifacts={hideActionsAndArtifacts}
					workspaceSetupStatus={workspaceSetupStatus}
					className={className}
					isSharedWithOrg={isSharedWithOrg}
					isOwner={isOwner}
					showSlackNotificationControl={showSlackNotificationControl}
					slackNotificationsEnabled={settings.slackNotificationsEnabled}
					onToggleSlackNotifications={handleToggleSlackNotifications}
					isEditHidden={isEditHidden}
					isRenameHidden={isRenameHidden}
					isCreateSessionHidden={isCreateSessionHidden}
					ownerDisplayName={ownerDisplayName}
					ownerInitials={ownerInitials}
					ownerProfilePictureUrl={ownerProfilePictureUrl}
					participantMembers={participantMembers}
					onOpenOwnerReassignment={onOpenOwnerReassignment}
					displayWorkingDirectory={effectiveWorkingDirectory}
					onOpenPermissionsDialog={() => setPermissionsDialogOpen(true)}
					onSaveName={handleSaveName}
					onSaveDirectory={handleSaveDirectory}
					onCopyDirectory={handleCopyDirectory}
					onOpenDirectory={handleOpenDirectory}
					onWorkspaceFocus={onWorkspaceFocus}
					onToggleTerminal={onToggleTerminal}
					isTerminalOpen={isTerminalOpen}
					onCreateSession={onCreateSession}
					onProceedToNextStep={onProceedToNextStep}
				/>
				{isOwner && (
					<PermissionsDialog
						taskId={task.id}
						isOpen={permissionsDialogOpen}
						onOpenChange={setPermissionsDialogOpen}
					/>
				)}
			</>
		)
	},
)

TaskSummary.displayName = 'TaskSummary'
