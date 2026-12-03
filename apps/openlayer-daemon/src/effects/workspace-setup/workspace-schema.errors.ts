import { Data } from 'effect'

type WorkspaceSchemaParseErrorFields = {
	readonly schemaName: string
	readonly message: string
	readonly taskId?: string
	readonly hostId?: string
	readonly rowId?: string
	readonly cause: unknown
}

export class InvalidWorkspaceSpecError extends Data.TaggedError(
	'InvalidWorkspaceSpecError',
)<WorkspaceSchemaParseErrorFields> {}

export class InvalidWorkspaceSetupStateError extends Data.TaggedError(
	'InvalidWorkspaceSetupStateError',
)<WorkspaceSchemaParseErrorFields> {}

export class InvalidWorkspaceSetupErrorError extends Data.TaggedError(
	'InvalidWorkspaceSetupErrorError',
)<WorkspaceSchemaParseErrorFields> {}
