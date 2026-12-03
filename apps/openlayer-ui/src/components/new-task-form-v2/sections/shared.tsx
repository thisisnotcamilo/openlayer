import type { Workflow } from '@/lib/new-task-form-axes'

export function normalizeSelectableWorkflow(workflow: Workflow): Workflow {
	return workflow === 'rpi' ? 'outline_only' : workflow
}

export const WORKFLOW_OPTIONS: { value: Workflow; label: string; description: string; badge?: string }[] = [
	{
		value: 'outline_only',
		label: 'RPI',
		description: 'Structured workflow with Research / Plan / Implement phases',
	},
	{
		value: 'prd_tdd',
		label: 'PRD-Oriented',
		description: 'Workflow with Product Requirements and Deep Technical Design phases',
		badge: 'alpha',
	},
	{
		value: 'oneshot',
		label: 'Oneshot',
		description: 'Implement the ticket or task directly',
	},
	{
		value: 'freeform',
		label: 'Freeform',
		description: 'A named group of ad-hoc agent sessions',
	},
]
