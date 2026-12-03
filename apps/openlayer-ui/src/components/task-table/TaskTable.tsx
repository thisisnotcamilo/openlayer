import { Avatar, AvatarFallback, AvatarImage } from '@openlayer/ui/components/avatar'
import { Button } from '@openlayer/ui/components/button'
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuTrigger,
} from '@openlayer/ui/components/context-menu'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@openlayer/ui/components/dropdown-menu'
import { UnreadBullet } from '@openlayer/ui/components/sidebar/status-indicators'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@openlayer/ui/components/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import { formatCompactRelativeTime, formatLocalAbsoluteTime } from '@openlayer/ui/lib/time-format'
import { Link } from '@tanstack/react-router'
import {
	type ColumnDef,
	createColumnHelper,
	flexRender,
	getCoreRowModel,
	type Row,
	useReactTable,
} from '@tanstack/react-table'
import { Archive, FolderArchive, Link as LinkIcon, MoreHorizontal, Settings } from 'lucide-react'
import { type FC, Fragment, memo, useCallback, useMemo, useRef } from 'react'

import { useFocusStore } from '@/hooks/stores/focusStore'
import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { useFocusCursorScroll } from '@/hooks/useFocusCursorScroll'
import { useKeybindingDisplays } from '@/hooks/useKeybindingDisplays'
import type { OrgMember } from '@/hooks/useOrgMembers'
import { hotkeysCatalog } from '@/hotkeysCatalog'
import { copyTaskDeepLink } from '@/utils/sharing-links'

import { cn } from '../../lib/utils'
import { TaskLabelCell } from './TaskLabelCell'
import { TasksEmptyState } from './TasksEmptyState'
import { TaskStatusIndicator } from './TaskStatusIndicator'

export interface TableTask {
	id: string
	name: string
	lastActivityAt: string
	sessionCount?: number
	created_at?: number | string
	archived?: boolean
	is_draft?: boolean
	isSharedWithOrg?: boolean
	isOwner?: boolean
	resource_owner_user_id?: string | null
	isUnread?: boolean
}

function RelativeTimeCell({ value }: { value: number | string | null | undefined }) {
	if (!value) return '-'
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className="cursor-help text-muted-foreground">{formatCompactRelativeTime(value)}</span>
			</TooltipTrigger>
			<TooltipContent>{formatLocalAbsoluteTime(value)}</TooltipContent>
		</Tooltip>
	)
}

interface TaskTableRowProps {
	row: Row<TableTask>
	isFocused: boolean
	hideLiveIndicators: boolean
	hideActionMenu: boolean
	onRowClick: (task: TableTask) => void
	onRowMouseEnter: (task: TableTask) => void
	onRowMouseLeave?: () => void
	renderActionMenu: (task: TableTask) => React.ReactNode
	onArchiveTask: ((task: TableTask) => void) | null
	onCreateSession: ((task: TableTask) => void) | null
}

const TaskTableRow = memo(
	function TaskTableRow({
		row,
		isFocused,
		hideLiveIndicators,
		hideActionMenu,
		onRowClick,
		onRowMouseEnter,
		onRowMouseLeave,
		renderActionMenu,
		onArchiveTask,
		onCreateSession,
	}: TaskTableRowProps) {
		const keybindingDisplays = useKeybindingDisplays()

		useCommandPaletteAction({
			id: 'archive-task',
			label: 'Archive task',
			icon: FolderArchive,
			shortcut: keybindingDisplays.archive,
			enabled: isFocused && !hideActionMenu && row.original.isOwner !== false && Boolean(onArchiveTask),
			onSelect: () => onArchiveTask?.(row.original),
		})

		// "Copy Task URL" for the focused row. Drafts are excluded — they have no
		// `/tasks/$taskId` route until launched.
		useCommandPaletteAction({
			id: 'copy-task-url',
			label: 'Copy task URL',
			icon: LinkIcon,
			shortcut: hotkeysCatalog.global.shortcuts.copyPrimaryUrl.display,
			enabled: isFocused && !row.original.is_draft,
			onSelect: () => void copyTaskDeepLink(row.original.id),
		})

		const tableRow = (
			<TableRow
				data-task-id={row.id}
				className={cn(
					'cursor-pointer transition-colors duration-200 border-l-2! border-b-0',
					isFocused
						? ['border-l-[var(--terminal-accent)]!', 'bg-accent/10']
						: ['border-l-transparent!', 'hover:bg-transparent!'],
				)}
				onClick={() => onRowClick(row.original)}
				onMouseEnter={() => onRowMouseEnter(row.original)}
				onMouseLeave={onRowMouseLeave}
			>
				<TableCell className="relative w-4 pr-4 pl-12 align-middle">
					{row.original.isUnread && (
						<span className="absolute left-6 top-1/2 -translate-y-1/2 inline-flex items-center justify-center">
							<UnreadBullet />
						</span>
					)}
					<div className="flex items-center justify-center">
						{!hideLiveIndicators && <TaskStatusIndicator taskId={row.id} />}
					</div>
				</TableCell>
				{row.getVisibleCells().map((cell, index) => (
					<Fragment key={cell.id}>
						<TableCell>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>
						{index === 0 && (
							<TableCell>
								{row.original.is_draft ? (
									<span className="text-xs text-muted-foreground">Draft</span>
								) : (
									!hideLiveIndicators && <TaskLabelCell taskId={row.id} />
								)}
							</TableCell>
						)}
					</Fragment>
				))}
				{!hideActionMenu && <TableCell className="w-[40px] pr-4">{renderActionMenu(row.original)}</TableCell>}
			</TableRow>
		)

		if (!onCreateSession || row.original.is_draft) return tableRow

		return (
			<ContextMenu>
				<ContextMenuTrigger asChild>{tableRow}</ContextMenuTrigger>
				<ContextMenuContent className="w-fit">
					<ContextMenuItem className="whitespace-nowrap" onSelect={() => onCreateSession(row.original)}>
						Create session
					</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>
		)
	},
	(prev, next) =>
		prev.row.id === next.row.id &&
		prev.isFocused === next.isFocused &&
		prev.row.original === next.row.original &&
		prev.hideLiveIndicators === next.hideLiveIndicators &&
		prev.hideActionMenu === next.hideActionMenu &&
		prev.onArchiveTask === next.onArchiveTask &&
		prev.onCreateSession === next.onCreateSession,
)

type TaskFocusCursor = 'task-draft' | 'archived-task'

type TaskTableFocus = { mode: 'store'; cursor: TaskFocusCursor } | { mode: 'controlled'; focusedTaskId: string | null }

const WiredTaskTableRow = memo(function WiredTaskTableRow(
	props: Omit<TaskTableRowProps, 'isFocused'> & { focusCursor: TaskFocusCursor },
) {
	const { focusCursor, ...rowProps } = props
	const isFocused = useFocusStore((state) =>
		focusCursor === 'archived-task'
			? state.focusedArchivedTaskId === props.row.id
			: state.focusedTaskDraftId === props.row.id,
	)

	return <TaskTableRow {...rowProps} isFocused={isFocused} />
})

type TaskTableActions =
	| { kind: 'read-only' }
	| { kind: 'archive-only'; onArchiveTask: (task: TableTask) => void }
	| {
			kind: 'full'
			onArchiveTask: (task: TableTask) => void
			onCreateSession: (task: TableTask) => void
			onManagePermissions: (task: TableTask) => void
	  }

export interface TaskTableProps {
	tasks: TableTask[]
	groups?: ReadonlyArray<{
		id: string
		title: string
		taskIds: readonly string[]
	}>
	focus: TaskTableFocus
	onRowClick: (task: TableTask) => void
	onRowMouseEnter: (task: TableTask) => void
	onRowMouseLeave?: () => void
	className?: string
	hideLiveIndicators?: boolean
	actions: TaskTableActions
	orgMembers?: Map<string, OrgMember>
}

const columnHelper = createColumnHelper<TableTask>()

function getUserInitials(firstName?: string, lastName?: string, email?: string): string {
	if (firstName || lastName) {
		return `${firstName?.[0] || ''}${lastName?.[0] || ''}`.toUpperCase()
	}
	return email ? (email[0]?.toUpperCase() ?? '?') : '?'
}

export const TaskTable: FC<TaskTableProps> = ({
	tasks,
	groups,
	focus,
	onRowClick,
	onRowMouseEnter,
	onRowMouseLeave,
	className,
	hideLiveIndicators = false,
	actions,
	orgMembers,
}) => {
	const hideActionMenu = actions.kind === 'read-only'
	const onArchiveTask = actions.kind === 'read-only' ? null : actions.onArchiveTask
	const onCreateSession = actions.kind === 'full' ? actions.onCreateSession : null
	const onManagePermissions = actions.kind === 'full' ? actions.onManagePermissions : null
	const tableRootRef = useRef<HTMLDivElement>(null)
	const columns = useMemo<ColumnDef<TableTask, unknown>[]>(() => {
		const columns: ColumnDef<TableTask, unknown>[] = [
			columnHelper.accessor('name', {
				header: 'Name',
				cell: (info) => {
					const name = info.getValue() || 'Untitled Task'
					const taskId = info.row.original.id
					const isDraft = info.row.original.is_draft
					return (
						<div className="max-w-[40vw]">
							<Link
								to={isDraft ? '/tasks/new' : '/tasks/$taskId'}
								params={isDraft ? {} : { taskId }}
								search={isDraft ? { draftId: taskId } : {}}
								preload="viewport"
								className="block truncate font-medium no-underline"
								onClick={(e) => e.stopPropagation()}
							>
								<Tooltip>
									<TooltipTrigger asChild>
										<span className="cursor-help">{name}</span>
									</TooltipTrigger>
									<TooltipContent className="max-w-[600px]">
										<span>{name}</span>
									</TooltipContent>
								</Tooltip>
							</Link>
						</div>
					)
				},
			}),
		]
		if (orgMembers) {
			columns.push(
				columnHelper.accessor('resource_owner_user_id', {
					header: 'Owner',
					cell: (info) => {
						const userId = info.getValue()
						if (!userId) return <span className="text-muted-foreground">-</span>
						const member = orgMembers.get(userId)
						if (!member)
							return <span className="text-muted-foreground text-xs truncate">{userId.slice(0, 8)}</span>
						const fullName = [member.firstName, member.lastName].filter(Boolean).join(' ') || member.email
						const initials = getUserInitials(member.firstName, member.lastName, member.email)
						return (
							<div className="flex items-center gap-2 min-w-0">
								<Avatar className="h-5 w-5 shrink-0">
									<AvatarImage src={member.profilePictureUrl ?? ''} alt={fullName} />
									<AvatarFallback className="text-[10px]">{initials}</AvatarFallback>
								</Avatar>
								<Tooltip>
									<TooltipTrigger asChild>
										<span className="text-sm truncate cursor-help">{fullName}</span>
									</TooltipTrigger>
									<TooltipContent>{fullName}</TooltipContent>
								</Tooltip>
							</div>
						)
					},
					enableSorting: false,
				}),
			)
		}
		columns.push(
			columnHelper.accessor('sessionCount', {
				header: 'Sessions',
				cell: (info) => {
					const count = info.getValue()
					return <span className="text-muted-foreground">{count ?? 0}</span>
				},
			}),
			columnHelper.accessor('created_at', {
				header: 'Created',
				cell: (info) => <RelativeTimeCell value={info.getValue()} />,
			}),
			columnHelper.accessor('lastActivityAt', {
				header: 'Updated',
				cell: (info) => <RelativeTimeCell value={info.getValue()} />,
			}),
		)
		return columns
	}, [orgMembers])

	const renderActionMenu = useCallback(
		(task: TableTask) => {
			const showShareOption = onManagePermissions !== null && task.isOwner !== false // Show if owner or ownership unknown
			const showArchiveOption = task.isOwner !== false
			const isShared = task.isSharedWithOrg === true

			const handleCopyDeepLink = async (e: React.MouseEvent) => {
				e.stopPropagation()
				await copyTaskDeepLink(task.id)
			}

			return (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="icon"
							className="h-6 w-6 cursor-pointer"
							aria-label="Task actions"
							onClick={(e) => e.stopPropagation()}
						>
							<MoreHorizontal className="h-3.5 w-3.5 text-accent hover:text-accent/80 transition-colors" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{isShared && (
							<DropdownMenuItem className="group cursor-pointer" onClick={handleCopyDeepLink}>
								<LinkIcon className="h-4 w-4 mr-2 group-hover:text-background group-focus:text-accent-foreground" />
								<span className="group-hover:text-background">Copy task deep link</span>
							</DropdownMenuItem>
						)}
						{isShared && (showArchiveOption || showShareOption) && <DropdownMenuSeparator />}
						{showArchiveOption && (
							<DropdownMenuItem
								className="group cursor-pointer"
								onClick={(e) => {
									e.stopPropagation()
									onArchiveTask?.(task)
								}}
							>
								<Archive className="h-4 w-4 mr-2 group-focus:text-accent-foreground" />
								Archive
							</DropdownMenuItem>
						)}
						{showShareOption && onManagePermissions && (
							<DropdownMenuItem
								className="group cursor-pointer"
								onClick={(e) => {
									e.stopPropagation()
									onManagePermissions(task)
								}}
							>
								<Settings className="h-4 w-4 mr-2 group-focus:text-accent-foreground" />
								Manage permissions
							</DropdownMenuItem>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
			)
		},
		[onArchiveTask, onManagePermissions],
	)

	const table = useReactTable({
		data: tasks,
		columns,
		getCoreRowModel: getCoreRowModel(),
		getRowId: (row) => row.id,
		sortDescFirst: true,
		initialState: {
			sorting: [{ id: 'lastActivityAt', desc: true }],
		},
	})

	useFocusCursorScroll(
		tableRootRef,
		(state) => {
			if (focus.mode !== 'store' || state.focusSource !== 'keyboard') return null
			const focusedId = focus.cursor === 'archived-task' ? state.focusedArchivedTaskId : state.focusedTaskDraftId
			return focusedId ? `[data-task-id="${CSS.escape(focusedId)}"]` : null
		},
		'instant',
	)
	// Keyed on the row array, not the table: `table` is a stable reference across
	// renders, so memoizing on it would freeze this map at the first render's rows.
	const rows = table.getRowModel().rows
	const rowsById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows])
	const columnCount = table.getVisibleLeafColumns().length + 2 + (hideActionMenu ? 0 : 1)

	if (tasks.length === 0 && !groups) {
		return <TasksEmptyState />
	}

	const renderRow = (row: Row<TableTask>) => {
		const rowProps = {
			row,
			hideLiveIndicators,
			hideActionMenu,
			onRowClick,
			onRowMouseEnter,
			onRowMouseLeave,
			renderActionMenu,
			onArchiveTask,
			onCreateSession,
		}

		return focus.mode === 'store' ? (
			<WiredTaskTableRow key={row.id} {...rowProps} focusCursor={focus.cursor} />
		) : (
			<TaskTableRow key={row.id} {...rowProps} isFocused={focus.focusedTaskId === row.id} />
		)
	}

	return (
		<div ref={tableRootRef} className={cn('overflow-auto', className)}>
			<Table>
				<TableHeader>
					{table.getHeaderGroups().map((headerGroup) => (
						<TableRow key={headerGroup.id}>
							<TableHead className="w-fit" />
							{headerGroup.headers.map((header, index) => (
								<Fragment key={header.id}>
									<TableHead>
										{header.isPlaceholder
											? null
											: flexRender(header.column.columnDef.header, header.getContext())}
									</TableHead>
									{index === 0 && <TableHead>Step</TableHead>}
								</Fragment>
							))}
							{!hideActionMenu && <TableHead className="w-[40px]" />}
						</TableRow>
					))}
				</TableHeader>
				<TableBody>
					{groups
						? groups.map((group) => {
								const rows = group.taskIds.flatMap((taskId) => {
									const row = rowsById.get(taskId)
									return row ? [row] : []
								})

								return (
									<Fragment key={group.id}>
										<TableRow className="hover:bg-muted/40">
											<TableCell colSpan={columnCount} className="bg-muted/30 py-2 font-semibold">
												{group.title}
												<span className="ml-2 text-xs font-normal text-muted-foreground">
													{rows.length}
												</span>
											</TableCell>
										</TableRow>
										{rows.length > 0 ? (
											rows.map(renderRow)
										) : (
											<TableRow className="hover:bg-transparent">
												<TableCell
													colSpan={columnCount}
													className="py-5 text-center text-sm text-muted-foreground"
												>
													No tasks
												</TableCell>
											</TableRow>
										)}
									</Fragment>
								)
							})
						: rows.map(renderRow)}
				</TableBody>
			</Table>
		</div>
	)
}
