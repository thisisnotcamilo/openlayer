import { Context, Data, type Effect } from 'effect'

interface WorkspaceSessionRunnerInput {
	readonly sessionId: string
}

/**
 * `Deferred` means the synced session or task row lags the authoritative API, so the caller may
 * try again later. `Skipped` means the local row says the session is no longer launchable.
 */
export type WorkspaceSessionLaunchHandoff = Data.TaggedEnum<{
	HandedOff: {}
	Deferred: { readonly reason: string }
	Skipped: { readonly reason: string }
}>
export const WorkspaceSessionLaunchHandoff = Data.taggedEnum<WorkspaceSessionLaunchHandoff>()

export interface WorkspaceSessionRunnerService {
	readonly handOffReadySession: (input: WorkspaceSessionRunnerInput) => Effect.Effect<WorkspaceSessionLaunchHandoff>
}

export class WorkspaceSessionRunner extends Context.Service<WorkspaceSessionRunner, WorkspaceSessionRunnerService>()(
	'WorkspaceSessionRunner',
) {}
