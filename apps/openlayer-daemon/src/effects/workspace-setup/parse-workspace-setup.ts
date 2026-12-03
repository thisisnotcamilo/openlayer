import { WorkspaceSetupError, WorkspaceSetupState, WorkspaceSpec } from '@openlayer/schemas/effect/workspace'
import { Effect, Predicate } from 'effect'
import * as Schema from 'effect/Schema'

import {
	InvalidWorkspaceSetupErrorError,
	InvalidWorkspaceSetupStateError,
	InvalidWorkspaceSpecError,
} from './workspace-schema.errors'

type WorkspaceSetupParseContext = {
	readonly taskId?: string
	readonly hostId?: string
	readonly rowId?: string
}

type WorkspaceSchemaParseError =
	| InvalidWorkspaceSpecError
	| InvalidWorkspaceSetupStateError
	| InvalidWorkspaceSetupErrorError

const safeWorkspaceSetupParseAttributes = (context: WorkspaceSetupParseContext): Record<string, string> => {
	const attributes: Record<string, string> = {}
	if (context.taskId !== undefined) attributes.task_id = context.taskId
	if (context.hostId !== undefined) attributes.host_id = context.hostId
	if (context.rowId !== undefined) attributes.row_id = context.rowId
	return attributes
}

const observeWorkspaceSetupParseFailure = (error: WorkspaceSchemaParseError) =>
	Effect.logError(error, error.cause).pipe(
		Effect.annotateLogs({
			error_type: error._tag,
			schema_name: error.schemaName,
			...safeWorkspaceSetupParseAttributes(error),
		}),
	)

export const parseWorkspaceSpec = (value: unknown, context: WorkspaceSetupParseContext = {}) =>
	Schema.decodeUnknownEffect(WorkspaceSpec)(value).pipe(
		Effect.mapError(
			(cause) =>
				new InvalidWorkspaceSpecError({
					...context,
					schemaName: 'WorkspaceSpec',
					message: 'Invalid workspace spec payload',
					cause,
				}),
		),
		Effect.tapError(observeWorkspaceSetupParseFailure),
		Effect.withSpan('workspace_setup.parse_spec', {
			attributes: { schema_name: 'WorkspaceSpec', ...safeWorkspaceSetupParseAttributes(context) },
		}),
	)

const applyTaskSourceCommitsToHostWorkspaceSpec = (
	hostWorkspaceSpec: WorkspaceSpec,
	taskWorkspaceSpec: WorkspaceSpec,
): WorkspaceSpec => {
	const sourceCommitByLocalPath = new Map(
		taskWorkspaceSpec.repos.flatMap((repository) =>
			repository.sourceCommit === undefined ? [] : [[repository.localPath, repository.sourceCommit] as const],
		),
	)
	return {
		...hostWorkspaceSpec,
		repos: hostWorkspaceSpec.repos.map((repository) => {
			const sourceCommit = sourceCommitByLocalPath.get(repository.localPath)
			return sourceCommit === undefined ? repository : { ...repository, sourceCommit }
		}),
	}
}

export const parseWorkspaceSpecForSetup = (
	input: { readonly resolvedWorkspaceSpec: unknown; readonly taskWorkspaceSpec: unknown },
	context: WorkspaceSetupParseContext = {},
) => {
	if (Predicate.isNullish(input.resolvedWorkspaceSpec)) return parseWorkspaceSpec(input.taskWorkspaceSpec, context)
	if (Predicate.isNullish(input.taskWorkspaceSpec)) return parseWorkspaceSpec(input.resolvedWorkspaceSpec, context)
	return parseWorkspaceSpec(input.resolvedWorkspaceSpec, context).pipe(
		Effect.flatMap((hostWorkspaceSpec) =>
			parseWorkspaceSpec(input.taskWorkspaceSpec, context).pipe(
				Effect.map((taskWorkspaceSpec) =>
					applyTaskSourceCommitsToHostWorkspaceSpec(hostWorkspaceSpec, taskWorkspaceSpec),
				),
				Effect.catchTag('InvalidWorkspaceSpecError', () => Effect.succeed(hostWorkspaceSpec)),
			),
		),
	)
}

export const parseWorkspaceSetupState = (value: unknown, context: WorkspaceSetupParseContext = {}) =>
	Schema.decodeUnknownEffect(WorkspaceSetupState)(value).pipe(
		Effect.mapError(
			(cause) =>
				new InvalidWorkspaceSetupStateError({
					...context,
					schemaName: 'WorkspaceSetupState',
					message: 'Invalid workspace setup state payload',
					cause,
				}),
		),
		Effect.tapError(observeWorkspaceSetupParseFailure),
		Effect.withSpan('workspace_setup.parse_state', {
			attributes: { schema_name: 'WorkspaceSetupState', ...safeWorkspaceSetupParseAttributes(context) },
		}),
	)

export const parseWorkspaceSetupError = (value: unknown, context: WorkspaceSetupParseContext = {}) =>
	Schema.decodeUnknownEffect(WorkspaceSetupError)(value).pipe(
		Effect.mapError(
			(cause) =>
				new InvalidWorkspaceSetupErrorError({
					...context,
					schemaName: 'WorkspaceSetupError',
					message: 'Invalid workspace setup error payload',
					cause,
				}),
		),
		Effect.tapError(observeWorkspaceSetupParseFailure),
		Effect.withSpan('workspace_setup.parse_error', {
			attributes: { schema_name: 'WorkspaceSetupError', ...safeWorkspaceSetupParseAttributes(context) },
		}),
	)
