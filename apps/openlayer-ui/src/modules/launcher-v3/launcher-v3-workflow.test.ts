import type { ResolvedTaskWorkflow } from '@openlayer/schemas/effect/taskconfiguration'
import { describe, expect, it } from 'vitest'

import {
	getLauncherWorkflowAutoAdvanceEdges,
	projectTaskAutoAdvanceFlags,
	resolveTaskWorkflow,
	selectTaskWorkflow,
	taskWorkflowTypeLabel,
	workflowChoiceForResolved,
} from './launcher-v3-workflow'

describe('resolveTaskWorkflow', () => {
	it.each([
		['rpi', 'outline_only', true],
		['prd-tdd', 'prd_tdd', true],
		['freeform', 'freeform', false],
	] as const)('resolves %s without emitting the legacy rpi value', (choice, workflowType, autoAdvance) => {
		const resolved = resolveTaskWorkflow(choice)
		expect(resolved).toEqual({ workflowType, autoAdvance })
		expect(resolved.workflowType).not.toBe('rpi')
	})

	it('maps each resolved workflow to its menu choice', () => {
		expect(workflowChoiceForResolved({ workflowType: 'outline_only', autoAdvance: true })).toBe('rpi')
		expect(workflowChoiceForResolved({ workflowType: 'prd_tdd', autoAdvance: false })).toBe('prd-tdd')
		expect(workflowChoiceForResolved({ workflowType: 'oneshot', autoAdvance: false })).toBe('freeform')
	})

	it('restores the prior toggle when returning to a guided workflow', () => {
		const rpiOff: ResolvedTaskWorkflow = { workflowType: 'outline_only', autoAdvance: false }
		const prd = selectTaskWorkflow(rpiOff, 'prd-tdd', {})
		expect(prd.workflow).toEqual({ workflowType: 'prd_tdd', autoAdvance: true })

		const restored = selectTaskWorkflow(prd.workflow, 'rpi', prd.memory)
		expect(restored.workflow).toEqual(rpiOff)
	})

	it.each([true, false])('remembers Freeform auto-advance %s when switching workflows', (autoAdvance) => {
		const freeform: ResolvedTaskWorkflow = { workflowType: 'freeform', autoAdvance }
		const guided = selectTaskWorkflow(freeform, 'rpi', {})
		const restored = selectTaskWorkflow(guided.workflow, 'freeform', guided.memory)

		expect(restored.workflow).toEqual(freeform)
		expect(restored.memory.freeform).toBe(autoAdvance)
	})
})

describe('taskWorkflowTypeLabel', () => {
	// Given a task stored with any workflow type, the task header shows the label the composer offered for it
	it.each([
		['outline_only', 'RPI'],
		['rpi', 'RPI'],
		['prd_tdd', 'PRD / TDD'],
		['freeform', 'Freeform'],
		['oneshot', 'Freeform'],
	] as const)('labels a %s task as %s', (workflowType, label) => {
		expect(taskWorkflowTypeLabel(workflowType)).toBe(label)
	})

	it('returns no label for a workflow type this build does not know', () => {
		expect(taskWorkflowTypeLabel('future_workflow')).toBeNull()
	})
})

describe('projectTaskAutoAdvanceFlags', () => {
	it.each(['now', 'later', 'never'] as const)('projects only PR for Freeform across %s timing', (timing) => {
		for (const autoAdvance of [true, false]) {
			expect(projectTaskAutoAdvanceFlags({ workflowType: 'freeform', autoAdvance }, timing)).toEqual({
				autoAdvanceQuestionsToResearch: false,
				autoAdvanceResearchToDesign: false,
				autoAdvanceAfterPlan: false,
				autoAdvanceWorktreeToImplementation: false,
				autoAdvanceImplementationToPr: autoAdvance,
			})
		}
	})

	it.each([
		[
			'RPI now',
			{ workflowType: 'outline_only', autoAdvance: true },
			'now',
			{ questions: true, design: true, worktree: false, pr: false },
		],
		[
			'RPI later',
			{ workflowType: 'outline_only', autoAdvance: true },
			'later',
			{ questions: true, design: true, worktree: true, pr: false },
		],
		[
			'PRD/TDD never',
			{ workflowType: 'prd_tdd', autoAdvance: true },
			'never',
			{ questions: true, design: true, worktree: false, pr: false },
		],
		[
			'Small',
			{ workflowType: 'oneshot', autoAdvance: true },
			'never',
			{ questions: false, design: false, worktree: false, pr: true },
		],
		[
			'Exploratory',
			{ workflowType: 'oneshot', autoAdvance: false },
			'never',
			{ questions: false, design: false, worktree: false, pr: false },
		],
		[
			'Freeform',
			{ workflowType: 'freeform', autoAdvance: false },
			'later',
			{ questions: false, design: false, worktree: false, pr: false },
		],
	] as const)('projects %s from the single toggle', (_name, workflow, timing, expected) => {
		const flags = projectTaskAutoAdvanceFlags(workflow, timing)
		expect(flags).toEqual({
			autoAdvanceQuestionsToResearch: expected.questions,
			autoAdvanceResearchToDesign: expected.design,
			autoAdvanceAfterPlan: false,
			autoAdvanceWorktreeToImplementation: expected.worktree,
			autoAdvanceImplementationToPr: expected.pr,
		})
	})

	it('turns every projected flag off when the toggle is off', () => {
		expect(
			Object.values(projectTaskAutoAdvanceFlags({ workflowType: 'prd_tdd', autoAdvance: false }, 'later')),
		).toEqual([false, false, false, false, false])
	})

	it('builds graph edges from the same projection', () => {
		expect(getLauncherWorkflowAutoAdvanceEdges({ workflowType: 'prd_tdd', autoAdvance: true }, 'later')).toEqual([
			{ fromLabel: 'rpi:research-questions', toLabel: 'rpi:research' },
			{ fromLabel: 'rpi:research', toLabel: 'rpi:design-prd' },
			{ fromLabel: 'rpi:worktree-setup', toLabel: 'rpi:implementation' },
		])
	})
})
