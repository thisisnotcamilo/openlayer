import type { KanbanCardModel as KanbanCard, KanbanColumns } from '@openlayer/ui/components/kanban'
import type { SessionLabel } from '@openlayer/ui/components/session-label-badge'
import { RPI_LABELS } from '@openlayer/ui/constants/rpi-skills'
import { Option, Schema } from 'effect'

import { activityMinute } from '@/lib/activitySorting'
import { aggregateTaskStatus } from '@/lib/taskStatus'

export type ColumnId = 'todo' | 'research-design' | 'planning' | 'implementation' | 'in-review'

export const KANBAN_COLUMN_DEFS: ReadonlyArray<{ id: ColumnId; title: string }> = [
	{ id: 'todo', title: 'Todo / Draft' },
	{ id: 'research-design', title: 'Research & Design' },
	{ id: 'planning', title: 'Planning' },
	{ id: 'implementation', title: 'Implementation' },
	{ id: 'in-review', title: 'In Review' },
]

const COLUMN_LABEL_NAMES = [
	'rpi:todo',
	'rpi:research-questions',
	'rpi:research',
	'rpi:design-prd',
	'rpi:design-tdd',
	'rpi:design',
	'rpi:structure',
	'rpi:plan',
	'rpi:worktree-setup',
	'rpi:implementation',
	'rpi:describe-pr',
	'rpi:review',
] as const
const ColumnLabelName = Schema.Literals(COLUMN_LABEL_NAMES)

export const LABEL_TO_COLUMN: Record<(typeof COLUMN_LABEL_NAMES)[number], ColumnId> = {
	'rpi:todo': 'todo',
	'rpi:research-questions': 'research-design',
	'rpi:research': 'research-design',
	'rpi:design-prd': 'research-design',
	'rpi:design-tdd': 'research-design',
	'rpi:design': 'research-design',
	'rpi:structure': 'planning',
	'rpi:plan': 'planning',
	'rpi:worktree-setup': 'implementation',
	'rpi:implementation': 'implementation',
	'rpi:describe-pr': 'in-review',
	'rpi:review': 'in-review',
}

export interface KanbanSessionInput {
	id?: string
	archived: boolean
	labels: SessionLabel[] | null
	last_activity_at: bigint | null
	resource_owner_user_id?: string | null
	status?: string | null
}

function getLabelProgressIndex(label: SessionLabel): number {
	return RPI_LABELS.findIndex((l) => l.name === label.name)
}

function nonEmptyLabels(labels: SessionLabel[] | null): labels is SessionLabel[] {
	return Array.isArray(labels) && labels.length > 0
}

function highestRankedLabel(labels: SessionLabel[]): SessionLabel | null {
	let best: SessionLabel | null = null
	let bestIndex = -1
	for (const label of labels) {
		const index = getLabelProgressIndex(label)
		if (index > bestIndex) {
			bestIndex = index
			best = label
		}
	}
	return best
}

interface AssignResult {
	columnId: ColumnId
	activity: bigint
	label: SessionLabel
}

function assignColumnInternal(sessions: KanbanSessionInput[]): AssignResult | null {
	let winner: KanbanSessionInput | null = null
	let winnerActivity = -1n

	for (const session of sessions) {
		if (session.archived) continue
		if (!nonEmptyLabels(session.labels)) continue
		const activity = session.last_activity_at ?? 0n
		if (winner === null || activity > winnerActivity) {
			winner = session
			winnerActivity = activity
		}
	}

	if (winner === null || !nonEmptyLabels(winner.labels)) return null

	const topLabel = highestRankedLabel(winner.labels)
	if (topLabel === null) return null
	const columnLabelName = Option.getOrUndefined(Schema.decodeUnknownOption(ColumnLabelName)(topLabel.name))

	return {
		columnId: columnLabelName === undefined ? 'todo' : LABEL_TO_COLUMN[columnLabelName],
		activity: winner.last_activity_at ?? 0n,
		label: topLabel,
	}
}

export function assignColumn(_task: { is_draft?: boolean }, sessions: KanbanSessionInput[]): ColumnId {
	const result = assignColumnInternal(sessions)
	return result?.columnId ?? 'todo'
}

export interface KanbanTaskInput {
	id: string
	name: string
	created_at?: bigint | null
	is_draft?: boolean
	resource_owner_user_id: string | null
	sessions: KanbanSessionInput[]
}

interface KanbanOwnerInfo {
	initials: string
	avatarUrl?: string
}

function getTaskOwnerIds(task: KanbanTaskInput): string[] {
	const ownerIds: string[] = []
	const seen = new Set<string>()

	const addOwner = (userId: string | null | undefined) => {
		if (!userId || seen.has(userId)) return
		seen.add(userId)
		ownerIds.push(userId)
	}

	addOwner(task.resource_owner_user_id)
	for (const session of task.sessions) {
		if (session.archived) continue
		addOwner(session.resource_owner_user_id)
	}

	return ownerIds
}

export interface BuildKanbanColumnsInput {
	tasks: KanbanTaskInput[]
	resolveOwner: (userId: string | null) => KanbanOwnerInfo
	unreadSessionIds?: Set<string>
}

interface CardWithActivity {
	card: KanbanCard
	activity: bigint
	createdAt: bigint
}

export function buildKanbanColumns(input: BuildKanbanColumnsInput): KanbanColumns {
	const unreadSessionIds = input.unreadSessionIds ?? new Set<string>()
	const buckets = new Map<ColumnId, CardWithActivity[]>()
	for (const def of KANBAN_COLUMN_DEFS) {
		buckets.set(def.id, [])
	}

	for (const task of input.tasks) {
		const assignment = assignColumnInternal(task.sessions)
		const columnId: ColumnId = assignment?.columnId ?? 'todo'
		const owner = input.resolveOwner(task.resource_owner_user_id)
		const owners = getTaskOwnerIds(task).map((userId) => ({ id: userId, ...input.resolveOwner(userId) }))
		const workflowLabel: SessionLabel = assignment?.label ?? { name: 'rpi:todo', title: 'todo' }
		const activity = assignment?.activity ?? -1n
		const ageTimestamp = assignment?.activity ?? task.created_at

		const status = aggregateTaskStatus(
			task.sessions
				.filter((session) => !session.archived)
				.map((session) => ({
					status: session.status ?? null,
					lastActivityAt: session.last_activity_at,
				})),
		)

		const isUnread = task.sessions.some(
			(session) => !session.archived && session.id !== undefined && unreadSessionIds.has(session.id),
		)

		buckets.get(columnId)?.push({
			activity,
			createdAt: task.created_at ?? 0n,
			card: {
				id: task.id,
				title: task.name,
				ageTimestampMs: ageTimestamp === null || ageTimestamp === undefined ? undefined : Number(ageTimestamp),
				ownerInitials: owner.initials,
				ownerAvatarUrl: owner.avatarUrl,
				owners,
				isDraft: task.is_draft ?? false,
				workflowLabel,
				status,
				isUnread,
			},
		})
	}

	return KANBAN_COLUMN_DEFS.map((def) => {
		const cards = (buckets.get(def.id) ?? [])
			.sort((a, b) => {
				const activityDifference = activityMinute(b.activity) - activityMinute(a.activity)
				if (activityDifference !== 0) return activityDifference
				if (b.createdAt === a.createdAt) return 0
				return b.createdAt > a.createdAt ? 1 : -1
			})
			.map((entry) => entry.card)

		return { id: def.id, title: def.title, cards }
	})
}
