import { Context, type Effect } from 'effect'

import type { FoldPromptRunError, FoldPromptTakeoverError, FoldSessionsShuttingDownError } from './fold-sessions.errors'
import type {
	FoldSessionInterruptOutcome,
	InterruptFoldSessionInput,
	RunFoldPromptInput,
} from './fold-sessions.schemas'

export class FoldSessionRunner extends Context.Service<
	FoldSessionRunner,
	{
		readonly runPrompt: (
			input: RunFoldPromptInput,
		) => Effect.Effect<void, FoldPromptRunError | FoldSessionsShuttingDownError | FoldPromptTakeoverError>
		readonly interruptSession: (input: InterruptFoldSessionInput) => Effect.Effect<FoldSessionInterruptOutcome>
		readonly shutdownActiveSessions: Effect.Effect<void>
		readonly activeSessionIds: Effect.Effect<ReadonlyArray<string>>
	}
>()('FoldSessionRunner') {}
