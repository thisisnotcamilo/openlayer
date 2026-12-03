import { KanbanCard, type KanbanCardModel, type KanbanCommenter } from '@openlayer/ui/components/kanban'
import { and, eq, useLiveQuery } from '@tanstack/react-db'
import { useNavigate } from '@tanstack/react-router'
import { FolderArchive, Link as LinkIcon, Pencil } from 'lucide-react'
import { useMemo } from 'react'

import { useSync } from '@/components/providers/SyncProvider'
import { useKanbanFocusStore } from '@/hooks/stores/kanbanFocusStore'
import { useCommandPaletteAction } from '@/hooks/useCommandPaletteAction'
import { useKeybindingDisplays } from '@/hooks/useKeybindingDisplays'
import { useOrgMembers } from '@/hooks/useOrgMembers'
import { hotkeysCatalog } from '@/hotkeysCatalog'
import { summarizeTaskComments } from '@/lib/kanban/summarizeTaskComments'
import { copyTaskDeepLink } from '@/utils/sharing-links'

/**
 * Deliberate per-card wired boundary.
 *
 * Runs its own live query for this task's unresolved artifact comments (keyed by
 * `task_id`) so that comment churn (add / resolve / delete / reply) re-renders
 * only the affected card rather than forcing the board/columns to re-derive. The
 * board, columns, and presentational `KanbanCard` stay pure.
 */
export type KanbanCardAccess = 'owner' | 'admin-override' | 'read-only'

export function WiredKanbanCard({
	card,
	access,
	onArchiveTask,
	onRenameTask,
	onForceArchiveTask,
	onForceRenameTask,
}: {
	card: KanbanCardModel
	access: KanbanCardAccess
	onArchiveTask: (taskId: string) => void
	onRenameTask: (taskId: string) => void
	onForceArchiveTask: (taskId: string) => void
	onForceRenameTask: (taskId: string) => void
}) {
	const { artifactCommentsCollection } = useSync()
	const { membersMap } = useOrgMembers()
	const navigate = useNavigate()
	const keybindingDisplays = useKeybindingDisplays()

	const isFocused = useKanbanFocusStore((state) => state.focusedTaskId === card.id)

	const isOwner = access === 'owner'
	const isAdminOverride = access === 'admin-override'
	const handleArchiveSelect = () => onArchiveTask(card.id)
	const handleForceArchiveSelect = () => onForceArchiveTask(card.id)
	const handleRenameSelect = () => onRenameTask(card.id)
	const handleForceRenameSelect = () => onForceRenameTask(card.id)

	useCommandPaletteAction({
		id: 'archive-task',
		label: 'Archive task',
		icon: FolderArchive,
		shortcut: keybindingDisplays.archive,
		enabled: isFocused && isOwner,
		onSelect: handleArchiveSelect,
	})

	useCommandPaletteAction({
		id: 'force-archive-task',
		label: 'Archive task',
		icon: FolderArchive,
		shortcut: keybindingDisplays.archive,
		enabled: isFocused && isAdminOverride,
		onSelect: handleForceArchiveSelect,
	})

	useCommandPaletteAction({
		id: 'force-rename-task',
		label: 'Rename task',
		icon: Pencil,
		shortcut: hotkeysCatalog.global.shortcuts.renameFocused.display,
		enabled: isFocused && isAdminOverride,
		onSelect: handleForceRenameSelect,
	})

	useCommandPaletteAction({
		id: 'rename-task',
		label: 'Rename task',
		icon: Pencil,
		shortcut: hotkeysCatalog.global.shortcuts.renameFocused.display,
		enabled: isFocused && isOwner,
		onSelect: handleRenameSelect,
	})

	const handleCopyUrlSelect = () => void copyTaskDeepLink(card.id)
	const handleCreateSessionSelect = () => navigate({ to: '/sessions/draft', search: { taskId: card.id } })

	// "Copy Task URL" for the focused card. Drafts are excluded — they have no
	// `/tasks/$taskId` route until launched.
	useCommandPaletteAction({
		id: 'copy-task-url',
		label: 'Copy task URL',
		icon: LinkIcon,
		shortcut: hotkeysCatalog.global.shortcuts.copyPrimaryUrl.display,
		enabled: isFocused && !card.isDraft,
		onSelect: handleCopyUrlSelect,
	})

	const { data: commentRows } = useLiveQuery(
		(q) =>
			q
				.from({ comments: artifactCommentsCollection })
				.where(({ comments }) =>
					and(eq(comments.task_id, card.id), eq(comments.is_deleted, false), eq(comments.is_resolved, false)),
				)
				.select(({ comments }) => ({
					id: comments.id,
					created_by_user_id: comments.created_by_user_id,
					reply_to_comment_id: comments.reply_to_comment_id,
				})),
		[artifactCommentsCollection, card.id],
	)

	const { commentCount, commenters } = useMemo(() => {
		const summary = summarizeTaskComments(
			(commentRows ?? []).map((row) => ({
				id: row.id,
				created_by_user_id: row.created_by_user_id,
				reply_to_comment_id: row.reply_to_comment_id,
			})),
		)

		const resolved: KanbanCommenter[] = summary.participantIds.map((userId) => {
			const member = membersMap.get(userId)
			const displayName = member
				? [member.firstName, member.lastName].filter(Boolean).join(' ') || member.email
				: userId
			return {
				name: displayName,
				avatarUrl: member?.profilePictureUrl ?? '',
			}
		})

		return { commentCount: summary.count, commenters: resolved }
	}, [commentRows, membersMap])

	const cardWithComments = useMemo<KanbanCardModel>(
		() => ({ ...card, commentCount, commenters }),
		[card, commentCount, commenters],
	)

	return (
		<KanbanCard
			// Keying by focus state re-lifecycles the card when focus changes, letting
			// the pure card scroll itself into view from a mount effect instead of a
			// reactive one (react.dev "resetting all state when a prop changes").
			key={isFocused ? 'focused' : 'blurred'}
			card={cardWithComments}
			isFocused={isFocused}
			onCreateSession={card.isDraft ? null : handleCreateSessionSelect}
			onArchiveTask={isOwner ? handleArchiveSelect : undefined}
			onRenameTask={isOwner ? handleRenameSelect : undefined}
			onForceArchiveTask={isAdminOverride ? handleForceArchiveSelect : null}
			onForceRenameTask={isAdminOverride ? handleForceRenameSelect : null}
			onCopyTaskUrl={card.isDraft ? undefined : handleCopyUrlSelect}
			onMouseEnter={() => {
				// Only follow the mouse once the pointer has actually moved (focusSource
				// flipped to 'mouse' by WiredBoardTasksView's mousemove handler), so keyboard
				// navigation isn't stolen by an incidental hover on mount/scroll.
				if (useKanbanFocusStore.getState().focusSource === 'mouse') {
					useKanbanFocusStore.getState().setFocusedTaskId(card.id, 'mouse')
				}
			}}
			onClick={() => {
				// Remember the card we left from so returning to the board restores
				// focus to it. Keyboard source so the restored card scrolls
				// into view and isn't stolen by an incidental hover on return.
				useKanbanFocusStore.getState().setFocusedTaskId(card.id, 'keyboard')
				if (card.isDraft) {
					navigate({ to: '/tasks/new', search: { draftId: card.id } })
				} else {
					navigate({ to: '/tasks/$taskId', params: { taskId: card.id } })
				}
			}}
		/>
	)
}
