import type { Workflow } from '@/lib/new-task-form-axes'

export function workflowUsesRpiArtifactPipeline(workflow: Workflow | undefined): boolean {
	return workflow === 'rpi' || workflow === 'outline_only' || workflow === 'prd_tdd'
}

export function workflowCreatesImplementationArtifact(workflow: Workflow | undefined): boolean {
	return workflow === 'oneshot'
}

/** Only RPI-pipeline workflows show the Slack artifact switch; every other workflow keeps notifications on. */
export function newTaskSlackNotificationsEnabled(
	workflow: Workflow | undefined,
	sendArtifactUpdatesToSlack: boolean,
): boolean {
	return !workflowUsesRpiArtifactPipeline(workflow) || sendArtifactUpdatesToSlack
}
