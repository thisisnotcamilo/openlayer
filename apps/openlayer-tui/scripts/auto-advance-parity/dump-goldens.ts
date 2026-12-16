/**
 * Dumps the auto-advance goldens for `openlayer_client::auto_advance` by running the web's own code:
 * which switches the task sidebar lists and how it names the plan switch
 * (`getVisibleAutoAdvanceToggles`, `getPlanAutoAdvanceCopy`), whose values apply
 * (`resolveTaskSettings`), and the switch a session's phase hands off through
 * (`sessionAutoAdvanceConfig`).
 *
 * Usage: bun dump-goldens.ts <goldens.json>
 */
import { writeFileSync } from 'node:fs'

import {
	TASK_WORKFLOW_TYPES,
	type TaskWorkflowType,
	WORKTREE_TIMINGS,
	type WorktreeTiming,
} from '../../../../packages/schemas/src/effect/taskconfiguration/task-configuration'
import { RPI_LABELS } from '../../../../packages/ui/src/constants/rpi-skills'
import {
	AUTO_ADVANCE_FIELD_TO_SETTINGS_KEY,
	sessionAutoAdvanceConfig,
} from '../../../openlayer-ui/src/lib/auto-advance-policy'
import {
	resolveTaskSettings,
	type TaskSettingsTask,
	type TaskSettingsUserOverride,
} from '../../../openlayer-ui/src/lib/task-settings'
import {
	getPlanAutoAdvanceCopy,
	getVisibleAutoAdvanceToggles,
} from '../../../openlayer-ui/src/lib/workflow-auto-advance'

const [goldensOut] = process.argv.slice(2)
if (!goldensOut) throw new Error('usage: bun dump-goldens.ts <goldens.json>')

/** One record per line, so a changed answer shows as one changed line. */
function write(path: string, value: Record<string, unknown[]>): void {
	const sections = Object.entries(value).map(
		([key, entry]) =>
			`\t${JSON.stringify(key)}: [\n${entry.map((item) => `\t\t${JSON.stringify(item)}`).join(',\n')}\n\t]`,
	)
	writeFileSync(path, `{\n${sections.join(',\n')}\n}\n`)
}

const workflowTypes: ReadonlyArray<TaskWorkflowType | null> = [...TASK_WORKFLOW_TYPES, null]
const worktreeTimings: ReadonlyArray<WorktreeTiming | null> = [...WORKTREE_TIMINGS, null]

// TaskSidebarPanel always passes the two research handlers and passes the rest only when
// `getVisibleAutoAdvanceToggles` lists them; SidebarWidgetAutoAdvance renders them in this order.
const SIDEBAR_ORDER = [
	'auto_advance_questions_to_research',
	'auto_advance_research_to_design',
	'auto_advance_after_plan',
	'auto_advance_worktree_to_implementation',
	'auto_advance_implementation_to_pr',
] as const
const ALWAYS_SHOWN = new Set<string>(SIDEBAR_ORDER.slice(0, 2))

const visible = workflowTypes.flatMap((workflowType) =>
	worktreeTimings.map((worktreeTiming) => {
		const toggles = getVisibleAutoAdvanceToggles(workflowType, worktreeTiming) as Set<string>
		return {
			workflowType,
			worktreeTiming,
			steps: SIDEBAR_ORDER.filter((field) => ALWAYS_SHOWN.has(field) || toggles.has(field)).map(
				(field) => AUTO_ADVANCE_FIELD_TO_SETTINGS_KEY[field],
			),
			planLabel: getPlanAutoAdvanceCopy(worktreeTiming).label,
		}
	}),
)

type Flags = Omit<TaskSettingsTask, 'resource_owner_user_id' | 'slack_notifications_enabled'>
const taskFlags: Flags = {
	auto_advance_questions_to_research: true,
	auto_advance_research_to_design: false,
	auto_advance_after_plan: true,
	auto_advance_worktree_to_implementation: false,
	auto_advance_implementation_to_pr: true,
}
// Every switch differs from the task's, so a fallback in the wrong direction shows in each field.
const overrideFlags: Flags = {
	auto_advance_questions_to_research: false,
	auto_advance_research_to_design: true,
	auto_advance_after_plan: false,
	auto_advance_worktree_to_implementation: true,
	auto_advance_implementation_to_pr: false,
}
const otherFlags: Flags = { ...overrideFlags, auto_advance_after_plan: true }

const task = {
	id: 't1',
	resource_owner_user_id: 'owner',
	slack_notifications_enabled: true,
	...taskFlags,
}
type SettingsRow = TaskSettingsUserOverride & { taskId: string; userId: string }
const rowSets = {
	none: [] as SettingsRow[],
	ownerRow: [{ taskId: 't1', userId: 'owner', ...overrideFlags }],
	viewerRow: [
		{ taskId: 't2', userId: 'viewer', ...otherFlags },
		{ taskId: 't1', userId: 'other', ...otherFlags },
		{ taskId: 't1', userId: 'viewer', ...overrideFlags },
	],
	viewerRowForAnotherTask: [{ taskId: 't2', userId: 'viewer', ...overrideFlags }],
}

const settings = [task, null].flatMap((currentTask) =>
	['owner', 'viewer', null].flatMap((userId) =>
		// Without a task only the all-off fallback applies, so one row set covers it.
		(currentTask ? Object.values(rowSets) : [rowSets.none]).map((settingsRows) => {
			// The row useTaskSettings's live query selects: this task's, for this user.
			const userSettings = settingsRows.find(
				(row) => currentTask && userId && row.taskId === currentTask.id && row.userId === userId,
			)
			const resolved = resolveTaskSettings(currentTask ?? undefined, userId ?? undefined, userSettings)
			return {
				task: currentTask && {
					id: currentTask.id,
					owner: currentTask.resource_owner_user_id,
					flags: taskFlags,
				},
				userId,
				rows: settingsRows,
				flags: Object.fromEntries(
					Object.values(AUTO_ADVANCE_FIELD_TO_SETTINGS_KEY).map((key) => [key, resolved[key]]),
				),
			}
		}),
	),
)

const label = (name: string) => RPI_LABELS.find((entry) => entry.name === name) ?? { name, title: name }
const labelLists: unknown[][] = [
	[],
	...RPI_LABELS.map((entry) => [entry]),
	[{ name: 'custom:thing', title: 'thing' }, label('rpi:plan')],
	[label('rpi:design-prd'), label('rpi:plan')],
	[label('rpi:structure'), label('rpi:implementation')],
	[label('rpi:todo'), label('rpi:research')],
	[label('rpi:worktree-setup'), label('rpi:research-questions')],
	[{ name: 'rpi:plan' }],
	[{ name: 'rpi:plan', title: 'plan', extra: 1 }],
	[42, null, 'rpi:plan', { title: 'plan' }, { name: 7, title: 'plan' }, label('rpi:research')],
	[{ name: 'rpi:plan', title: 5 }, label('rpi:implementation')],
]
const next = labelLists.flatMap((labels) =>
	workflowTypes.map((workflowType) => {
		const config = sessionAutoAdvanceConfig(labels, workflowType)
		return {
			labels,
			workflowType,
			show: config.show,
			step: config.field && AUTO_ADVANCE_FIELD_TO_SETTINGS_KEY[config.field],
			nextStepName: config.nextStepName,
		}
	}),
)

write(goldensOut, { visible, settings, next })
