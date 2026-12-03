import {
	WorkspaceSetupStages,
	type AcceptedWorkspaceSetupSkip,
	type RepoWorkspaceSetupProgress,
	type WorkspaceSetupError,
	type WorkspaceSetupStage,
	type WorkspaceSetupState,
	type WorkspaceSpec,
} from '@openlayer/schemas/effect/workspace'
import { Effect } from 'effect'

import {
	WorkspaceSetupFinishedStateInvalidError,
	WorkspaceSetupRetryConflictError,
	WorkspaceSetupSkipNotAllowedError,
	WorkspaceSetupStaleIntentError,
} from '../../effects/services/workspace-setup/workspace-setup.errors'

export const makeInitialWorkspaceSetupState = (spec: WorkspaceSpec): WorkspaceSetupState => ({
	specVersion: spec.specVersion,
	repos: spec.repos.map(({ localPath }) => ({ localPath, status: 'setup_requested' })),
})

export const deriveWorkspaceSetupStatus = (state: WorkspaceSetupState): WorkspaceSetupStage => {
	if (state.repos.length === 0) return 'done'
	return WorkspaceSetupStages.find((stage) => state.repos.some((repo) => repo.status === stage)) ?? 'done'
}

// The Tauri form sends a finished ledger when the experiment is off; never trust it to match the spec.
export const parseFinishedWorkspaceSetupStateForSpec = ({
	spec,
	state,
	taskId,
	hostId,
}: {
	readonly spec: WorkspaceSpec
	readonly state: WorkspaceSetupState
	readonly taskId: string
	readonly hostId: string
}) => {
	return Effect.gen(function* () {
		const expectedPaths = spec.repos.map((repo) => repo.localPath)
		const actualPaths = state.repos.map((repo) => repo.localPath)
		const expectedLocalPaths = new Set(expectedPaths)
		const actualLocalPaths = new Set(actualPaths)
		if (
			state.specVersion !== spec.specVersion ||
			expectedLocalPaths.size !== expectedPaths.length ||
			actualLocalPaths.size !== actualPaths.length ||
			actualLocalPaths.size !== expectedLocalPaths.size ||
			actualPaths.some((localPath) => !expectedLocalPaths.has(localPath)) ||
			state.repos.some((repo) => repo.status !== 'done')
		) {
			return yield* Effect.fail(
				new WorkspaceSetupFinishedStateInvalidError({
					taskId,
					hostId,
					reason: 'Finished setup state does not match the workspace spec',
				}),
			)
		}
		return state
	})
}

const requireMatchingError = (
	state: WorkspaceSetupState,
	error: WorkspaceSetupError | null,
	localPath: string,
	stage: WorkspaceSetupStage,
	taskId: string,
	hostId: string,
): Effect.Effect<RepoWorkspaceSetupProgress, WorkspaceSetupRetryConflictError | WorkspaceSetupStaleIntentError> => {
	return Effect.gen(function* () {
		const repo = state.repos.find((candidate) => candidate.localPath === localPath)
		if (!repo) {
			return yield* Effect.fail(
				new WorkspaceSetupStaleIntentError({
					taskId,
					hostId,
					localPath,
					stage,
					reason: 'The workspace no longer contains the requested repository',
				}),
			)
		}
		if (!error || error.localPath !== localPath || error.stage !== stage || repo.status !== stage) {
			return yield* Effect.fail(
				new WorkspaceSetupRetryConflictError({
					taskId,
					hostId,
					localPath,
					stage,
				}),
			)
		}
		return repo
	})
}

export const applyRetryIntentToWorkspaceSetupState = (input: {
	readonly state: WorkspaceSetupState
	readonly error: WorkspaceSetupError | null
	readonly localPath: string
	readonly stage: WorkspaceSetupStage
	readonly taskId: string
	readonly hostId: string
}) => {
	return requireMatchingError(
		input.state,
		input.error,
		input.localPath,
		input.stage,
		input.taskId,
		input.hostId,
	).pipe(Effect.as({ state: input.state, error: null }))
}

export const applySkipIntentToWorkspaceSetupState = (input: {
	readonly state: WorkspaceSetupState
	readonly error: WorkspaceSetupError | null
	readonly localPath: string
	readonly stage: WorkspaceSetupStage
	readonly userId: string
	readonly now: number
	readonly taskId: string
	readonly hostId: string
}) => {
	return Effect.gen(function* () {
		if (input.stage !== 'copy_globs' && input.stage !== 'setup_command') {
			return yield* Effect.fail(
				new WorkspaceSetupSkipNotAllowedError({
					taskId: input.taskId,
					hostId: input.hostId,
					localPath: input.localPath,
					stage: input.stage,
				}),
			)
		}
		const repo = yield* requireMatchingError(
			input.state,
			input.error,
			input.localPath,
			input.stage,
			input.taskId,
			input.hostId,
		)
		const nextStage: WorkspaceSetupStage = input.stage === 'copy_globs' ? 'setup_command' : 'done'
		const repos = input.state.repos.map(
			(candidate): RepoWorkspaceSetupProgress =>
				candidate.localPath === repo.localPath ? { ...candidate, status: nextStage } : candidate,
		)
		const finishedAt = repos.every((candidate) => candidate.status === 'done')
			? (input.state.finishedAt ?? input.now)
			: input.state.finishedAt
		const acceptedSkipBase = {
			localPath: input.localPath,
			stage: input.stage,
			skippedByUserId: input.userId,
			skippedAt: input.now,
		}
		const acceptedSkipWithCommand = input.error?.command
			? { ...acceptedSkipBase, command: input.error.command }
			: acceptedSkipBase
		const acceptedSkip: AcceptedWorkspaceSetupSkip = input.error?.message
			? { ...acceptedSkipWithCommand, errorMessage: input.error.message }
			: acceptedSkipWithCommand
		const acceptedSkips = input.state.acceptedSkips ?? []
		const nextState: WorkspaceSetupState = {
			...input.state,
			repos,
			acceptedSkips: [...acceptedSkips, acceptedSkip],
		}
		if (finishedAt === undefined) {
			return { state: nextState, error: null }
		}
		return {
			state: {
				...nextState,
				finishedAt,
			},
			error: null,
		}
	})
}

export const applyDaemonProgressUpdateToWorkspaceSetupState = ({
	state,
	repo,
	taskId,
	hostId,
}: {
	readonly state: WorkspaceSetupState
	readonly repo: RepoWorkspaceSetupProgress
	readonly taskId: string
	readonly hostId: string
}) => {
	return Effect.gen(function* () {
		const current = state.repos.find((candidate) => candidate.localPath === repo.localPath)
		if (!current) {
			return yield* Effect.fail(
				new WorkspaceSetupStaleIntentError({
					taskId,
					hostId,
					localPath: repo.localPath,
					stage: repo.status,
					reason: 'Daemon update references an unknown repository',
				}),
			)
		}
		const currentIndex = WorkspaceSetupStages.indexOf(current.status)
		const nextIndex = WorkspaceSetupStages.indexOf(repo.status)
		if (nextIndex < currentIndex || nextIndex > currentIndex + 1) {
			return yield* Effect.fail(
				new WorkspaceSetupStaleIntentError({
					taskId,
					hostId,
					localPath: repo.localPath,
					stage: repo.status,
					reason: 'Daemon update attempted an invalid stage transition',
				}),
			)
		}
		const merged: RepoWorkspaceSetupProgress = {
			...current,
			...repo,
			preflight: repo.preflight ?? current.preflight,
			worktree: repo.worktree ?? current.worktree,
			copyGlobs: repo.copyGlobs ?? current.copyGlobs,
			setupCommand: repo.setupCommand ?? current.setupCommand,
		}
		return {
			...state,
			repos: state.repos.map((candidate) => (candidate.localPath === repo.localPath ? merged : candidate)),
		}
	})
}
