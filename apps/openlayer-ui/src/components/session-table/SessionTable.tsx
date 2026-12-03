import { Table, TableBody, TableHead, TableHeader, TableRow } from '@openlayer/ui/components/table'
import { type FC, type ReactNode, useEffect, useRef, useState } from 'react'

import { useFocusCursorScroll } from '@/hooks/useFocusCursorScroll'
import type { OrgMember } from '@/hooks/useOrgMembers'

import { cn } from '../../lib/utils'
import { ArchivedSessionsEmptyState } from './ArchivedSessionsEmptyState'
import { SessionsEmptyState } from './SessionsEmptyState'
import { SessionTableRow } from './SessionTableRow'
import { getSessionStatusClass, getSessionStatusDisplay, type TableSession } from './types'
import { type SessionFocusCursor, WiredSessionTableRow } from './WiredSessionTableRow'

export interface SessionTableProps {
	sessions: TableSession[]
	focusedSessionId?: string | null
	focusCursor?: SessionFocusCursor

	isArchivedView?: boolean
	isDraftsView?: boolean
	hideTaskColumn?: boolean
	compactMode?: boolean

	editingSessionId?: string | null
	onEditingChange?: (sessionId: string | null) => void

	onFocusSession: (session: TableSession) => void
	onBlurSession: () => void
	onActivateSession: (session: TableSession) => void
	onActivateDraft?: (session: TableSession) => void

	onSaveTitle: (sessionId: string, newTitle: string) => void
	onOpenArchiveDialog?: (session: TableSession) => void
	onOpenBypassDialog?: (session: TableSession) => void

	onCreateSession?: () => void
	onOpenCommandPalette?: () => void
	onNavigateToSessions?: () => void

	isShareLinkHidden?: boolean

	createdByColumnMembers?: Map<string, OrgMember>

	className?: string
	stickyHeader?: boolean
}

const defaultRenderSessionStatus = (session: TableSession): ReactNode => {
	return <span className={getSessionStatusClass(session.status)}>{getSessionStatusDisplay(session.status)}</span>
}

export const SessionTable: FC<SessionTableProps> = ({
	sessions,
	focusedSessionId,
	focusCursor = 'session',
	isArchivedView = false,
	isDraftsView = false,
	hideTaskColumn = false,
	compactMode = false,
	editingSessionId: externalEditingSessionId,
	onEditingChange,
	onFocusSession,
	onBlurSession,
	onActivateSession,
	onActivateDraft,
	onSaveTitle,
	onOpenArchiveDialog,
	onOpenBypassDialog,
	onCreateSession,
	onOpenCommandPalette,
	onNavigateToSessions,
	isShareLinkHidden = false,
	createdByColumnMembers,
	className,
	stickyHeader = false,
}) => {
	const rootRef = useRef<HTMLDivElement>(null)
	const isStoreBacked = focusedSessionId === undefined

	const [internalEditingSessionId, setInternalEditingSessionId] = useState<string | null>(null)
	const [editValue, setEditValue] = useState('')
	const [prevEditingSessionId, setPrevEditingSessionId] = useState<string | null | undefined>(
		externalEditingSessionId,
	)

	const editingSessionId =
		externalEditingSessionId !== undefined ? externalEditingSessionId : internalEditingSessionId
	const setEditingSessionId = (sessionId: string | null) => {
		if (onEditingChange) {
			onEditingChange(sessionId)
		} else {
			setInternalEditingSessionId(sessionId)
		}
	}

	if (externalEditingSessionId !== prevEditingSessionId) {
		setPrevEditingSessionId(externalEditingSessionId)
		if (externalEditingSessionId) {
			const session = sessions.find((s) => s.id === externalEditingSessionId)
			if (session) {
				setEditValue(session.title || session.summary || '')
			}
		}
	}

	useEffect(() => {
		if (!isStoreBacked && focusedSessionId && rootRef.current) {
			const focusedRow = Array.from(rootRef.current.querySelectorAll<HTMLElement>('[data-session-id]')).find(
				(row) => row.dataset.sessionId === focusedSessionId,
			)
			if (focusedRow) {
				focusedRow.scrollIntoView({ behavior: 'auto', block: 'nearest' })
			}
		}
	}, [focusedSessionId, isStoreBacked])

	useFocusCursorScroll(
		rootRef,
		(state) => {
			if (!isStoreBacked || state.focusSource !== 'keyboard') return null
			const focusedId =
				focusCursor === 'archived-session' ? state.focusedArchivedSessionId : state.focusedSessionId
			return focusedId ? `[data-session-id="${CSS.escape(focusedId)}"]` : null
		},
		'auto',
	)

	const startEdit = (sessionId: string, currentTitle: string) => {
		setEditingSessionId(sessionId)
		setEditValue(currentTitle)
	}

	const saveEdit = () => {
		if (editingSessionId) {
			onSaveTitle(editingSessionId, editValue)
			setEditingSessionId(null)
			setEditValue('')
		}
	}

	const cancelEdit = () => {
		setEditingSessionId(null)
		setEditValue('')
	}

	const handleRowClick = (session: TableSession) => {
		if (session.status === 'draft' && onActivateDraft) {
			onActivateDraft(session)
		} else {
			onActivateSession(session)
		}
	}

	if (sessions.length === 0) {
		if (isArchivedView) {
			return <ArchivedSessionsEmptyState onNavigateBack={onNavigateToSessions} />
		}
		if (isDraftsView) {
			return null
		}
		return <SessionsEmptyState onCreateSession={onCreateSession} onOpenCommandPalette={onOpenCommandPalette} />
	}

	return (
		<div ref={rootRef} className={cn('h-full flex flex-col', className)}>
			<div className="flex-1 min-h-0 overflow-auto">
				<Table>
					<TableHeader className={stickyHeader ? 'sticky top-0 bg-background z-10' : ''}>
						<TableRow>
							{!isDraftsView && <TableHead className="pl-16">Status</TableHead>}
							<TableHead className={isDraftsView ? 'pl-16' : ''}>Title</TableHead>
							{!isDraftsView && <TableHead>Labels</TableHead>}
							{!hideTaskColumn && <TableHead>Task</TableHead>}
							{createdByColumnMembers && <TableHead>Created by</TableHead>}
							{!compactMode && <TableHead>Working directory</TableHead>}
							{!compactMode && <TableHead>Updated</TableHead>}
							{!isArchivedView && <TableHead className="w-[40px]" />}
						</TableRow>
					</TableHeader>
					<TableBody>
						{sessions.map((session) => {
							const rowProps = {
								session,
								isDraftsView,
								hideTaskColumn,
								compactMode,
								createdByColumnMembers: createdByColumnMembers ?? null,
								hideActionMenu: isArchivedView,
								isShareLinkHidden,
								isEditing: editingSessionId === session.id,
								editValue: editingSessionId === session.id ? editValue : '',
								onEditChange: setEditValue,
								onEditSave: saveEdit,
								onEditCancel: cancelEdit,
								onStartEdit: () => startEdit(session.id, session.title || session.summary || ''),
								onRowClick: () => handleRowClick(session),
								onRowMouseEnter: () => onFocusSession(session),
								onRowMouseLeave: onBlurSession,
								onOpenArchiveDialog: () => onOpenArchiveDialog?.(session),
								onOpenBypassDialog: () => onOpenBypassDialog?.(session),
								renderSessionStatus: defaultRenderSessionStatus,
							}

							return isStoreBacked ? (
								<WiredSessionTableRow key={session.id} {...rowProps} focusCursor={focusCursor} />
							) : (
								<SessionTableRow
									key={session.id}
									{...rowProps}
									isFocused={focusedSessionId === session.id}
								/>
							)
						})}
					</TableBody>
				</Table>
			</div>
		</div>
	)
}
