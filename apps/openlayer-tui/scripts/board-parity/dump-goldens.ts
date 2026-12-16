/**
 * Dumps the board parity files for `openlayer_client::board` by running the web's own code
 * (ADR-54, ADR-44 criterion 5):
 *
 * - `<rpi.json>`: `RPI_LABELS`, `KANBAN_COLUMN_DEFS`, and `LABEL_TO_COLUMN`, which the Rust crate
 *   compiles in, so there is no hand-copied ranking to drift.
 * - `<goldens.json>`: fixture tasks and sessions, and what `buildScopedKanbanColumns`,
 *   `aggregateTaskStatus`, `tasksByRecency`, and the drafts query make of them.
 *
 * Usage: bun dump-goldens.ts <rpi.json> <goldens.json>
 */
import { writeFileSync } from 'node:fs'

import { createCollection, createLiveQueryCollection, localOnlyCollectionOptions } from '@tanstack/react-db'

import { RPI_LABELS } from '../../../../packages/ui/src/constants/rpi-skills'
import { KANBAN_COLUMN_DEFS, LABEL_TO_COLUMN } from '../../../openlayer-ui/src/lib/kanban/columnEngine'
import { buildScopedKanbanColumns, groupSessionsByTaskId } from '../../../openlayer-ui/src/lib/kanban/scopedColumns'
import { draftTasksQuery } from '../../../openlayer-ui/src/lib/tasks/draftTasksQuery'
import { tasksByRecency } from '../../../openlayer-ui/src/lib/tasks/tasksByRecency'
import type { TaskScope } from '../../../openlayer-ui/src/lib/tasks/taskScope'
import { aggregateTaskStatus } from '../../../openlayer-ui/src/lib/taskStatus'

const [rpiOut, goldensOut] = process.argv.slice(2)
if (!rpiOut || !goldensOut) throw new Error('usage: bun dump-goldens.ts <rpi.json> <goldens.json>')

/** Reads each value before `toJSON`, which a web import may install on BigInt to make strings. */
function bigintsAsNumbers(this: Record<string, unknown>, key: string, entry: unknown): unknown {
	const raw = this[key]
	return typeof raw === 'bigint' ? Number(raw) : entry
}

const write = (path: string, value: unknown) =>
	writeFileSync(path, `${JSON.stringify(value, bigintsAsNumbers, '\t')}\n`)

write(rpiOut, { labels: RPI_LABELS, columns: KANBAN_COLUMN_DEFS, labelToColumn: LABEL_TO_COLUMN })

/** The start of a minute, so offsets below it stay inside one activity minute. */
const T = 29_933_333n * 60_000n
const MINUTE = 60_000n

interface Label {
	name: string
	title: string
}
interface TaskRow {
	id: string
	name: string
	slug: string | null
	created_at: bigint
	updated_at: bigint
	archived: boolean
	is_draft: boolean
	resource_owner_user_id: string
	project_id: string | null
	default_working_directory: string | null
	ticket_id: string | null
	ticket_description: string | null
	ticket_provider: string | null
}
interface SessionRow {
	id: string
	task_id: string | null
	created_by: string
	resource_owner_user_id: string
	labels: Label[] | null
	archived: boolean
	last_activity_at: bigint | null
	status: string
}

const tasks: TaskRow[] = []
const sessions: SessionRow[] = []

function task(id: string, fields: Partial<TaskRow> = {}): void {
	tasks.push({
		id,
		name: `Task ${id}`,
		slug: id,
		created_at: T - 100n * MINUTE,
		updated_at: T - 90n * MINUTE,
		archived: false,
		is_draft: false,
		resource_owner_user_id: 'u1',
		project_id: null,
		default_working_directory: '/work',
		ticket_id: null,
		ticket_description: null,
		ticket_provider: null,
		...fields,
	})
}

function session(taskId: string | null, id: string, fields: Partial<SessionRow> = {}): void {
	sessions.push({
		id,
		task_id: taskId,
		created_by: 'u1',
		resource_owner_user_id: 'u1',
		labels: [],
		archived: false,
		last_activity_at: T - 50n * MINUTE,
		status: 'ready_for_input',
		...fields,
	})
}

const label = (name: string): Label => RPI_LABELS.find((entry) => entry.name === name) ?? { name, title: name }

// One task per RPI label, each a minute apart, so every label's column shows.
RPI_LABELS.forEach((rpi, index) => {
	task(`label-${index}`, { created_at: T - 200n * MINUTE + BigInt(index) })
	session(`label-${index}`, `label-${index}-s`, { labels: [rpi], last_activity_at: T - BigInt(30 + index) * MINUTE })
})

// The most recent labelled session wins; archived and unlabelled newer sessions do not count.
task('multi', { resource_owner_user_id: 'u2' })
session('multi', 'multi-old', { labels: [label('rpi:implementation')], last_activity_at: T - 20n * MINUTE })
session('multi', 'multi-new', {
	labels: [label('rpi:research')],
	last_activity_at: T - 10n * MINUTE,
	resource_owner_user_id: 'u3',
	status: 'running',
})
session('multi', 'multi-archived', {
	labels: [label('rpi:review')],
	last_activity_at: T - 5n * MINUTE,
	archived: true,
	resource_owner_user_id: 'u4',
	status: 'needs_approval',
})
session('multi', 'multi-unlabelled', { labels: [], last_activity_at: T - 4n * MINUTE, status: 'failed' })
session('multi', 'multi-null-labels', { labels: null, last_activity_at: T - 3n * MINUTE })

// Several labels on one session: the highest ranked wins.
task('ranked')
session('ranked', 'ranked-s', { labels: [label('rpi:plan'), label('rpi:research'), label('rpi:todo')] })

// Equal activity on two labelled sessions: the first in activity order wins.
task('equal-activity')
session('equal-activity', 'equal-a', { labels: [label('rpi:design')], last_activity_at: T - 15n * MINUTE })
session('equal-activity', 'equal-b', { labels: [label('rpi:plan')], last_activity_at: T - 15n * MINUTE })

// Unknown labels: alone they rank nowhere; beside an RPI label the RPI label wins.
task('unknown-only')
session('unknown-only', 'unknown-only-s', { labels: [{ name: 'custom:thing', title: 'thing' }] })
task('unknown-mixed')
session('unknown-mixed', 'unknown-mixed-s', {
	labels: [
		{ name: 'custom:thing', title: 'thing' },
		label('rpi:design-tdd'),
		{ name: 'rpi:new-phase', title: 'new' },
	],
})

// A labelled session without activity counts as activity 0.
task('no-activity')
session('no-activity', 'no-activity-s', { labels: [label('rpi:structure')], last_activity_at: null })

// No sessions: todo, aged by the task's creation.
task('bare', { created_at: T - 7n * MINUTE })

// Ties: same activity minute, ordered by created_at; equal created_at keeps input order.
for (const [id, offset, created] of [
	['tie-a', 1_000n, 10n],
	['tie-b', 59_000n, 30n],
	['tie-c', 30_000n, 20n],
	['tie-d', 2_000n, 20n],
	['tie-e', 61_000n, 5n],
] as const) {
	task(id, { created_at: T - 300n * MINUTE + created })
	session(id, `${id}-s`, { labels: [label('rpi:plan')], last_activity_at: T - 2n * MINUTE + offset })
}

// Unlabelled tasks in todo tie at activity -1 and fall back to created_at.
task('todo-old', { created_at: T - 400n * MINUTE })
session('todo-old', 'todo-old-s', { labels: [], last_activity_at: T })
task('todo-new', { created_at: T - 399n * MINUTE })

// Owners: the task's, then each active session's, once each, archived sessions left out.
task('owners', { resource_owner_user_id: 'u2' })
session('owners', 'owners-1', {
	labels: [label('rpi:research-questions')],
	created_by: 'u3',
	resource_owner_user_id: 'u3',
	last_activity_at: T - 40n * MINUTE,
})
session('owners', 'owners-2', { created_by: 'u1', resource_owner_user_id: 'u2' })
session('owners', 'owners-3', { created_by: 'u4', resource_owner_user_id: 'u4', archived: true })
session('owners', 'owners-4', { created_by: 'u1', resource_owner_user_id: 'u1', last_activity_at: null })

// Another user's task the current user has no session on.
task('theirs', { resource_owner_user_id: 'u3' })
session('theirs', 'theirs-s', { created_by: 'u3', resource_owner_user_id: 'u3', labels: [label('rpi:review')] })

// Statuses rolled up per card.
const STATUS_MIXES: Array<[string, Array<[string, bigint | null, boolean?]>]> = [
	[
		'status-approval',
		[
			['needs_approval', T - 60n * MINUTE],
			['failed', T - 59n * MINUTE],
		],
	],
	[
		'status-failed-recent',
		[
			['lost', T - 60n * MINUTE],
			['failed', T - 59n * MINUTE],
		],
	],
	[
		'status-failed-old',
		[
			['failed', T - 60n * MINUTE],
			['lost', T - 59n * MINUTE],
		],
	],
	['status-archived-only', [['needs_approval', T - 60n * MINUTE, true]]],
	[
		'status-pending',
		[
			['launching', T - 60n * MINUTE],
			['interrupt_requested', null],
		],
	],
]
for (const [id, mix] of STATUS_MIXES) {
	task(id)
	mix.forEach(([status, activity, archived], index) =>
		session(id, `${id}-${index}`, { status, last_activity_at: activity, archived: archived ?? false }),
	)
}

// Drafts and archived tasks never show on the board or in the list.
task('draft-mine-old', { is_draft: true, updated_at: T - 5n * MINUTE, name: '' })
task('draft-mine-new', { is_draft: true, updated_at: T - 1n * MINUTE, ticket_id: 'ENG-1', ticket_provider: 'linear' })
task('draft-mine-a-tie', { is_draft: true, updated_at: T - 5n * MINUTE })
task('draft-mine-archived', { is_draft: true, archived: true, updated_at: T })
task('draft-theirs', { is_draft: true, resource_owner_user_id: 'u2', updated_at: T })
task('archived', { archived: true })
session('archived', 'archived-s', { labels: [label('rpi:plan')] })
session(null, 'detached', { labels: [label('rpi:plan')] })

// A list row's activity comes from its latest session, else the task's updated_at.
task('list-updated', { updated_at: T - 1n * MINUTE, created_at: T - 500n * MINUTE })
task('list-archived-session', { created_at: T - 501n * MINUTE })
session('list-archived-session', 'list-archived-session-s', { archived: true, last_activity_at: T + MINUTE })

const SCOPES: Array<{ case: string; scope: TaskScope }> = [
	{ case: 'everything', scope: { mode: 'everything', selectedUserIds: [], currentUserId: 'u1' } },
	{ case: 'mine', scope: { mode: 'mine', selectedUserIds: [], currentUserId: 'u1' } },
	{ case: 'mine signed out', scope: { mode: 'mine', selectedUserIds: [], currentUserId: null } },
	{ case: 'mine ignores selection', scope: { mode: 'mine', selectedUserIds: ['u3'], currentUserId: 'u1' } },
	{ case: 'selected u2', scope: { mode: 'everything', selectedUserIds: ['u2'], currentUserId: 'u1' } },
	{ case: 'selected u2 and u3', scope: { mode: 'everything', selectedUserIds: ['u2', 'u3'], currentUserId: 'u1' } },
	{ case: 'selected nobody owns', scope: { mode: 'everything', selectedUserIds: ['u9'], currentUserId: 'u1' } },
]

const boards = SCOPES.map(({ case: name, scope }) => ({
	case: name,
	scope,
	columns: buildScopedKanbanColumns({
		taskRows: tasks,
		sessionsByTaskId: groupSessionsByTaskId(sessions),
		scope,
		unreadSessionIds: new Set(),
		resolveOwner: () => ({ initials: '' }),
	}).map((column) => ({
		id: column.id,
		title: column.title,
		cards: column.cards.map((card) => ({
			id: card.id,
			title: card.title,
			ageTimestampMs: card.ageTimestampMs ?? null,
			owners: card.owners?.map((owner) => owner.id) ?? [],
			workflowLabel: card.workflowLabel,
			status: card.status ?? null,
		})),
	})),
}))

const lists = SCOPES.map(({ case: name, scope }) => ({
	case: name,
	scope,
	rows: tasksByRecency(
		tasks.filter((row) => row.archived === false),
		sessions,
		{ filter: { kind: 'scope', scope } },
	).map((row) => ({
		id: row.id,
		latestSessionActivity: row.latestSessionActivity,
		sessionCount: row.sessionCount,
	})),
}))

const SESSION_STATUSES = [
	'ready_for_launch',
	'waiting_for_workspace',
	'draft',
	'launching',
	'running',
	'failed',
	'ready_for_input',
	'needs_approval',
	'waiting_for_usage_limit',
	'interrupt_requested',
	'interrupted',
	'resuming',
	'lost',
]
type StatusInput = { status: string; lastActivityAt: bigint | null }
const STATUS_CASES: StatusInput[][] = [
	[],
	...SESSION_STATUSES.map((status) => [{ status, lastActivityAt: T }]),
	...SESSION_STATUSES.map((status) => [
		{ status: 'interrupted', lastActivityAt: T + 1n },
		{ status, lastActivityAt: T },
	]),
	[
		{ status: 'failed', lastActivityAt: T },
		{ status: 'running', lastActivityAt: T },
	],
	[
		{ status: 'running', lastActivityAt: T },
		{ status: 'failed', lastActivityAt: T },
	],
	[
		{ status: 'failed', lastActivityAt: null },
		{ status: 'lost', lastActivityAt: null },
	],
	[
		{ status: 'interrupt_requested', lastActivityAt: T },
		{ status: 'resuming', lastActivityAt: T - 1n },
	],
	[
		{ status: 'failed', lastActivityAt: T + 5n },
		{ status: 'needs_approval', lastActivityAt: T },
	],
]
const statuses = STATUS_CASES.map((input) => ({ input, expected: aggregateTaskStatus(input) ?? null }))

async function drafts(userId: string): Promise<string[]> {
	const collection = createCollection(
		localOnlyCollectionOptions({ id: `tasks-${userId}`, getKey: (row: TaskRow) => row.id, initialData: tasks }),
	)
	const live = createLiveQueryCollection({
		// The local collection stands in for the synced one; the query only reads its rows.
		query: (q) => draftTasksQuery(q, collection as never, userId),
		startSync: true,
	})
	await live.preload()
	return live.toArray.map((row) => row.id)
}

write(goldensOut, {
	tasks,
	sessions,
	boards,
	lists,
	statuses,
	drafts: [
		{ userId: 'u1', expected: await drafts('u1') },
		{ userId: 'u2', expected: await drafts('u2') },
	],
})
