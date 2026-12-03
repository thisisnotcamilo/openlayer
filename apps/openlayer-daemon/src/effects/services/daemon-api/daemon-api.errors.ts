import type { WorkspaceRepositoryActorSnapshot } from '@openlayer/schemas/effect/project-workspace'
import { Data } from 'effect'

export class DaemonSettingsGetError extends Data.TaggedError('DaemonSettingsGetError')<{
	readonly cause: unknown
}> {}

export class DaemonSessionUpdateError extends Data.TaggedError('DaemonSessionUpdateError')<{
	readonly cause: unknown
}> {}

export class DaemonConversationEventCreateError extends Data.TaggedError('DaemonConversationEventCreateError')<{
	readonly cause: unknown
}> {}

export class DaemonUsageRecordError extends Data.TaggedError('DaemonUsageRecordError')<{
	readonly cause: unknown
}> {}

export class DaemonConversationStreamHydrationError extends Data.TaggedError('DaemonConversationStreamHydrationError')<{
	readonly cause: unknown
}> {}

export class DaemonAgentCommandsReportError extends Data.TaggedError('DaemonAgentCommandsReportError')<{
	readonly cause: unknown
}> {}

export class DaemonTaskCapabilityError extends Data.TaggedError('DaemonTaskCapabilityError')<{
	readonly cause: unknown
}> {}

export class DaemonApprovalCreateError extends Data.TaggedError('DaemonApprovalCreateError')<{
	readonly cause: unknown
}> {}

export class DaemonFoldSessionEventAppendError extends Data.TaggedError('DaemonFoldSessionEventAppendError')<{
	readonly cause: unknown
}> {}

export class DaemonFoldSessionEventListError extends Data.TaggedError('DaemonFoldSessionEventListError')<{
	readonly cause: unknown
}> {}

export class DaemonWorkspaceRepositoryApiError extends Data.TaggedError('DaemonWorkspaceRepositoryApiError')<{
	readonly cause: unknown
}> {}

export class DaemonWorkspaceRepositoryStatusUnavailable extends Data.TaggedError(
	'DaemonWorkspaceRepositoryStatusUnavailable',
)<{
	readonly workspaceId: string
	readonly repositoryIdentity: string
	readonly code: 'NOT_FOUND' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'BAD_REQUEST'
}> {}

export class DaemonWorkspaceRepositoryStatusChanged extends Data.TaggedError('DaemonWorkspaceRepositoryStatusChanged')<{
	readonly snapshot: WorkspaceRepositoryActorSnapshot
}> {}

export class DaemonWorkspaceSessionSetupError extends Data.TaggedError('DaemonWorkspaceSessionSetupError')<{
	readonly cause: unknown
}> {}

export class DaemonWorkspaceSessionSetupNotFound extends Data.TaggedError('DaemonWorkspaceSessionSetupNotFound')<{
	readonly sessionId: string
	readonly workspaceId: string
}> {}

export class DaemonTaskWorkspaceContextNotFound extends Data.TaggedError('DaemonTaskWorkspaceContextNotFound')<{
	readonly taskId: string
}> {}

export class DaemonTaskWorkspaceContextError extends Data.TaggedError('DaemonTaskWorkspaceContextError')<{
	readonly taskId: string
	readonly cause: unknown
}> {}
