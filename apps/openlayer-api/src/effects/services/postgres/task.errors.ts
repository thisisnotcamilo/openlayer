import type { Access } from '@openlayer/db/authz'
import { Data } from 'effect'

export class TaskNotFoundError extends Data.TaggedError('TaskNotFoundError')<{
	taskId: string
}> {}

export class TaskPermissionDeniedError extends Data.TaggedError('TaskPermissionDeniedError')<{
	taskId: string
	userId: string
	required: Access
	actual: Access
}> {}
