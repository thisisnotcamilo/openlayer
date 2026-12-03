import { Data, Effect } from 'effect'

import { loadConfiguredRepoContext } from '@/lib/configured-repos/service'
import { commitAttributionEnv } from '@/lib/git/commit-attribution'
import { ensureOpenlayerPluginOnDisk, ensureRpiPluginOnDisk } from '@/plugins/ensure-plugin'

export class ClaudePreparationAdapterError extends Data.TaggedError('ClaudePreparationAdapterError')<{
	readonly capability:
		| 'rpi-plugin'
		| 'openlayer-plugin'
		| 'artifact-paths'
		| 'configured-repositories'
		| 'commit-attribution'
	readonly cause: unknown
}> {}

const adaptPreparationPromise = <A>(
	capability: ClaudePreparationAdapterError['capability'],
	operation: () => Promise<A>,
) =>
	Effect.tryPromise({
		try: operation,
		catch: (cause) => new ClaudePreparationAdapterError({ capability, cause }),
	}).pipe(Effect.tapError(Effect.logError), Effect.withSpan(`claude.preparation.${capability.replaceAll('-', '_')}`))

export const materializeRpiPlugin = () => adaptPreparationPromise('rpi-plugin', () => ensureRpiPluginOnDisk())
export const materializeOpenlayerPlugin = () =>
	adaptPreparationPromise('openlayer-plugin', () => ensureOpenlayerPluginOnDisk())

export const prepareArtifactPaths = (input: {
	readonly workingDirectory: string
	readonly taskId: string
	readonly taskSlug: string
	readonly setupArtifactPaths: (
		cwd: string,
		taskId: string,
		taskSlug: string,
	) => Promise<{ storagePath: string; symlinkPath: string }>
}): Effect.Effect<{ readonly storagePath: string; readonly symlinkPath: string }, ClaudePreparationAdapterError> =>
	adaptPreparationPromise('artifact-paths', () =>
		input.setupArtifactPaths(input.workingDirectory, input.taskId, input.taskSlug),
	)

export const readConfiguredRepositoryContext = (input: {
	readonly workingDirectory: string
	readonly sessionId: string
	readonly workspaceDirectories?: string[]
	readonly workspaceSourcePath?: string
}) =>
	adaptPreparationPromise('configured-repositories', () => {
		const args: Parameters<typeof loadConfiguredRepoContext>[0] = {
			cwd: input.workingDirectory,
			sessionId: input.sessionId,
		}
		if (input.workspaceDirectories) args.workspaceDirectories = input.workspaceDirectories
		if (input.workspaceSourcePath !== undefined) args.workspaceSourcePath = input.workspaceSourcePath
		return loadConfiguredRepoContext(args)
	})

export const readCommitAttributionEnvironment = (input: {
	readonly sessionId: string
	readonly workingDirectory: string
}) =>
	adaptPreparationPromise('commit-attribution', () =>
		commitAttributionEnv(input.sessionId, { cwd: input.workingDirectory }),
	)
