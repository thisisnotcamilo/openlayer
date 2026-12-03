import type { WorkspaceSetupStage } from '@openlayer/schemas/effect/workspace'
import { Data } from 'effect'

export class WorkspaceSetupRowNotFoundError extends Data.TaggedError('WorkspaceSetupRowNotFoundError')<{
	readonly taskId: string
	readonly hostId?: string
	readonly rowId?: string
}> {}

export class WorkspaceSetupInvalidSpecError extends Data.TaggedError('WorkspaceSetupInvalidSpecError')<{
	readonly taskId: string
	readonly hostId: string
	readonly cause?: unknown
}> {}

export class WorkspaceSetupInvalidStateError extends Data.TaggedError('WorkspaceSetupInvalidStateError')<{
	readonly taskId: string
	readonly hostId: string
	readonly rowId?: string
	readonly schemaName: 'workspace_setup_state' | 'workspace_setup_error' | 'workspace_setup_row' | 'workspace_spec'
	readonly reason: string
	readonly cause?: unknown
}> {}

export class WorkspaceSetupFinishedStateInvalidError extends Data.TaggedError(
	'WorkspaceSetupFinishedStateInvalidError',
)<{
	readonly taskId: string
	readonly hostId: string
	readonly reason: string
}> {}

export class WorkspaceSetupStaleIntentError extends Data.TaggedError('WorkspaceSetupStaleIntentError')<{
	readonly taskId: string
	readonly hostId: string
	readonly localPath?: string
	readonly stage?: WorkspaceSetupStage
	readonly reason: string
}> {}

export class WorkspaceSetupRetryConflictError extends Data.TaggedError('WorkspaceSetupRetryConflictError')<{
	readonly taskId: string
	readonly hostId: string
	readonly localPath: string
	readonly stage: WorkspaceSetupStage
}> {}

export class WorkspaceSetupSkipNotAllowedError extends Data.TaggedError('WorkspaceSetupSkipNotAllowedError')<{
	readonly taskId: string
	readonly hostId: string
	readonly localPath: string
	readonly stage: WorkspaceSetupStage
}> {}

export class WorkspaceSetupPersistenceError extends Data.TaggedError('WorkspaceSetupPersistenceError')<{
	readonly operation: string
	readonly taskId: string
	readonly hostId?: string
	readonly rowId?: string
	readonly cause: unknown
}> {}

export class WorkspaceSetupNotFoundError extends Data.TaggedError('WorkspaceSetupNotFoundError')<{
	readonly taskId: string
	readonly hostId?: string
	readonly rowId?: string
}> {}

export class WorkspaceSetupIntentRejectedError extends Data.TaggedError('WorkspaceSetupIntentRejectedError')<{
	readonly taskId: string
	readonly hostId: string
	readonly localPath?: string
	readonly stage?: WorkspaceSetupStage
	readonly reason: 'invalid_state' | 'retry_conflict' | 'skip_not_allowed' | 'stale_intent'
}> {}

export class WorkspaceSetupUnavailableError extends Data.TaggedError('WorkspaceSetupUnavailableError')<{
	readonly taskId: string
	readonly retryable: boolean
}> {}

export type WorkspaceSetupMutationError =
	| WorkspaceSetupNotFoundError
	| WorkspaceSetupIntentRejectedError
	| WorkspaceSetupUnavailableError

export type WorkspaceSetupDaemonUpdateError =
	| WorkspaceSetupNotFoundError
	| WorkspaceSetupIntentRejectedError
	| WorkspaceSetupUnavailableError

export type WorkspaceSetupCreateError = WorkspaceSetupIntentRejectedError | WorkspaceSetupUnavailableError
