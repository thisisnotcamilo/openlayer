import {
	TASK_WORKFLOW_TYPES,
	type ResolvedTaskWorkflow,
	type ResolvedTaskWorkflowType,
	type TaskAutoAdvanceFlags,
	type TaskWorkflowType,
	type WorktreeTiming,
} from '@openlayer/schemas/effect/taskconfiguration'
import type { AutoAdvanceEdge } from '@openlayer/ui/components/workflow-graph'

export type WorkflowSelectorChoice = 'rpi' | 'prd-tdd' | 'freeform'

export interface LauncherWorkflowOption {
	value: WorkflowSelectorChoice
	label: string
	description: string
}

export const WORKFLOW_OPTIONS: readonly LauncherWorkflowOption[] = [
	{
		value: 'rpi',
		label: 'RPI',
		description: 'Research, design, outline, implement, and prepare the pull request',
	},
	{
		value: 'prd-tdd',
		label: 'PRD / TDD',
		description: 'Define product requirements and technical design before implementation',
	},
	{
		value: 'freeform',
		label: 'Freeform',
		description: 'Start direct work from the prompt without a guided workflow',
	},
]

export const DEFAULT_RESOLVED_TASK_WORKFLOW: Readonly<ResolvedTaskWorkflow> = {
	workflowType: 'outline_only',
	autoAdvance: true,
}

export function resolveTaskWorkflow(choice: WorkflowSelectorChoice): ResolvedTaskWorkflow {
	switch (choice) {
		case 'rpi':
			return { workflowType: 'outline_only', autoAdvance: true }
		case 'prd-tdd':
			return { workflowType: 'prd_tdd', autoAdvance: true }
		case 'freeform':
			return { workflowType: 'freeform', autoAdvance: false }
	}
}

export function workflowChoiceForResolved(workflow: ResolvedTaskWorkflow): WorkflowSelectorChoice {
	switch (workflow.workflowType) {
		case 'outline_only':
			return 'rpi'
		case 'prd_tdd':
			return 'prd-tdd'
		case 'oneshot':
		case 'freeform':
			return 'freeform'
	}
}

/** The composer's label for a stored workflow type, or null for a value this build does not know. */
export function taskWorkflowTypeLabel(workflowType: string): string | null {
	if (!(TASK_WORKFLOW_TYPES as readonly string[]).includes(workflowType)) return null
	const stored = workflowType as TaskWorkflowType
	const choice = workflowChoiceForResolved({
		workflowType: stored === 'rpi' ? 'outline_only' : stored,
		autoAdvance: false,
	})
	return WORKFLOW_OPTIONS.find((option) => option.value === choice)?.label ?? null
}

export function workflowLabel(workflow: ResolvedTaskWorkflow): string {
	switch (workflow.workflowType) {
		case 'outline_only':
			return 'RPI'
		case 'prd_tdd':
			return 'PRD / TDD'
		case 'oneshot':
			return workflow.autoAdvance ? 'Small' : 'Exploratory'
		case 'freeform':
			return 'Freeform'
	}
}

export type WorkflowAutoAdvanceMemory = Partial<Record<ResolvedTaskWorkflowType, boolean>>

export function selectTaskWorkflow(
	current: ResolvedTaskWorkflow,
	choice: WorkflowSelectorChoice,
	memory: WorkflowAutoAdvanceMemory,
): { workflow: ResolvedTaskWorkflow; memory: WorkflowAutoAdvanceMemory } {
	const resolved = resolveTaskWorkflow(choice)
	const nextMemory = { ...memory, [current.workflowType]: current.autoAdvance }
	const autoAdvance = nextMemory[resolved.workflowType] ?? resolved.autoAdvance
	return {
		workflow: { workflowType: resolved.workflowType, autoAdvance },
		memory: { ...nextMemory, [resolved.workflowType]: autoAdvance },
	}
}

export function projectTaskAutoAdvanceFlags(
	workflow: ResolvedTaskWorkflow,
	worktreeTiming: WorktreeTiming,
): TaskAutoAdvanceFlags {
	const guided = workflow.workflowType === 'outline_only' || workflow.workflowType === 'prd_tdd'
	return {
		autoAdvanceQuestionsToResearch: workflow.autoAdvance && guided,
		autoAdvanceResearchToDesign: workflow.autoAdvance && guided,
		autoAdvanceAfterPlan: false,
		autoAdvanceWorktreeToImplementation: workflow.autoAdvance && guided && worktreeTiming === 'later',
		autoAdvanceImplementationToPr:
			workflow.autoAdvance && (workflow.workflowType === 'oneshot' || workflow.workflowType === 'freeform'),
	}
}

export function getLauncherWorkflowAutoAdvanceEdges(
	workflow: ResolvedTaskWorkflow,
	worktreeTiming: WorktreeTiming,
): AutoAdvanceEdge[] {
	const flags = projectTaskAutoAdvanceFlags(workflow, worktreeTiming)
	const edges: AutoAdvanceEdge[] = []
	if (flags.autoAdvanceQuestionsToResearch) {
		edges.push({ fromLabel: 'rpi:research-questions', toLabel: 'rpi:research' })
	}
	if (flags.autoAdvanceResearchToDesign) {
		edges.push({
			fromLabel: 'rpi:research',
			toLabel: workflow.workflowType === 'prd_tdd' ? 'rpi:design-prd' : 'rpi:design',
		})
	}
	if (flags.autoAdvanceWorktreeToImplementation) {
		edges.push({ fromLabel: 'rpi:worktree-setup', toLabel: 'rpi:implementation' })
	}
	if (flags.autoAdvanceImplementationToPr) {
		edges.push({ fromLabel: 'rpi:implementation', toLabel: 'rpi:describe-pr' })
	}
	return edges
}
