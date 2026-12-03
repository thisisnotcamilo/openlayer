import { Data } from 'effect'

export class TaskOwnerTaskNotFoundError extends Data.TaggedError('TaskOwnerTaskNotFoundError')<{
	readonly taskId: string
}> {}

export class TaskOwnerReassignmentForbiddenError extends Data.TaggedError('TaskOwnerReassignmentForbiddenError')<{
	readonly taskId: string
	readonly actingUserId: string
}> {}

export class TaskOwnerRecipientIneligibleError extends Data.TaggedError('TaskOwnerRecipientIneligibleError')<{
	readonly taskId: string
	readonly newOwnerUserId: string
}> {}

export class TaskOwnerRecipientUnchangedError extends Data.TaggedError('TaskOwnerRecipientUnchangedError')<{
	readonly taskId: string
	readonly ownerUserId: string
}> {}

export class TaskOwnerDirectoryFailureError extends Data.TaggedError('TaskOwnerDirectoryFailureError')<{
	readonly taskId: string
	readonly newOwnerUserId: string
	readonly cause: unknown
}> {}

export class TaskOwnerDatabaseFailureError extends Data.TaggedError('TaskOwnerDatabaseFailureError')<{
	readonly taskId: string
	readonly newOwnerUserId: string
	readonly retryable: boolean
	readonly cause: unknown
}> {}
