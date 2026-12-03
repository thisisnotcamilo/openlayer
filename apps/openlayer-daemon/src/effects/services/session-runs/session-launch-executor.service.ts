import { Context, type Effect } from 'effect'

import type { SessionChangeMessage } from '@/collections/types'

interface ExecuteSessionLaunchInput {
	readonly session: SessionChangeMessage['value']
}

export interface SessionLaunchExecutorService {
	readonly executeSessionLaunch: (input: ExecuteSessionLaunchInput) => Effect.Effect<void>
}

export class SessionLaunchExecutor extends Context.Service<SessionLaunchExecutor, SessionLaunchExecutorService>()(
	'SessionLaunchExecutor',
) {}
