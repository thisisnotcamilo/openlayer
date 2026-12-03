import { Context, type Effect } from 'effect'

import type { DaemonApi } from '../daemon-api/daemon-api.service'
import type { WorkspaceSessionLaunchIdentity, WorkspaceSessionLaunchState } from './workspace-session-launch.machine'
import type { WorkspaceSessionRunner } from './workspace-session-runner.service'

export type { WorkspaceSessionLaunchIdentity } from './workspace-session-launch.machine'

export type WorkspaceSessionLaunchStateTag = WorkspaceSessionLaunchState['_tag']

export interface WorkspaceSessionLaunchActorsService {
	/**
	 * Returns once the hint is accepted, not when the session launches. The actor keeps the caller's
	 * `DaemonApi` and `WorkspaceSessionRunner` for its whole life, so both are requirements here.
	 */
	readonly ensureLaunchActor: (
		identity: WorkspaceSessionLaunchIdentity,
	) => Effect.Effect<void, never, DaemonApi | WorkspaceSessionRunner>
	readonly waitForLaunchActorExit: (input: { readonly sessionId: string }) => Effect.Effect<void>
	/** Resolves immediately when no actor is registered, so callers must pair it with a hint. */
	readonly waitForLaunchActorState: (input: {
		readonly sessionId: string
		readonly state: WorkspaceSessionLaunchStateTag
	}) => Effect.Effect<void>
}

export class WorkspaceSessionLaunchActors extends Context.Service<
	WorkspaceSessionLaunchActors,
	WorkspaceSessionLaunchActorsService
>()('WorkspaceSessionLaunchActors') {}
