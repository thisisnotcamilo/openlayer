import type { Session } from '@openlayer/db/tables/sessions'
import type { Task } from '@openlayer/db/tables/tasks'

type SessionInformationSession = Pick<
	Session,
	'id' | 'host_id' | 'coding_agent' | 'provider' | 'model' | 'effort' | 'permissions_mode'
>
type SessionInformationTask = Pick<Task, 'id' | 'slug' | 'workspace_id'>

export function renderSessionInformation(
	session: SessionInformationSession,
	task: SessionInformationTask | null | undefined,
): string {
	return [
		'<openlayer_session>',
		`Session ID: ${session.id}`,
		`Task ID: ${task?.id ?? 'none'}`,
		`Task slug: ${task?.slug ?? 'none'}`,
		`Workspace ID: ${task?.workspace_id ?? 'none'}`,
		`Host ID: ${session.host_id}`,
		`Coding agent: ${session.coding_agent}`,
		`Provider: ${session.provider ?? 'none'}`,
		`Model: ${session.model ?? 'none'}`,
		`Effort: ${session.effort ?? 'none'}`,
		`Permissions mode: ${session.permissions_mode}`,
		'</openlayer_session>',
	].join('\n')
}
