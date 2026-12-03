import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import * as Path from 'effect/Path'
import { expect } from 'vitest'

import { makeTaskDiffWorkspaceForProjectWorkspace } from '../../src/effects/services/task-diff/task-diff-workspace'
import {
	FIXTURE_HOST_ID,
	FIXTURE_TASK_ID,
	FIXTURE_WORKSPACE_ID,
	makeTaskWorkspaceContext,
} from '../helpers/task-workspace-context-fixture'

const RESOLVED_COMMIT = 'b'.repeat(40)

describe('makeTaskDiffWorkspaceForProjectWorkspace', () => {
	it.effect('diffs each worktree against the commit the host resolved, not the snapshot base', () =>
		Effect.gen(function* () {
			// Given a repository whose snapshot pins one base commit but the host resolved and checked out another
			const context = makeTaskWorkspaceContext({
				repositories: [
					{
						repositoryIdentity: 'github.com/humanlayer/api',
						materializedPath: `/home/dev/.openlayer/workspaces/${FIXTURE_WORKSPACE_ID}/api`,
						resolvedCommit: RESOLVED_COMMIT,
					},
				],
			})

			// When the daemon builds the task diff workspace for a session on that host
			const workspace = yield* makeTaskDiffWorkspaceForProjectWorkspace(context, {
				id: 'session-1',
				task_id: FIXTURE_TASK_ID,
				host_id: FIXTURE_HOST_ID,
				working_directory: `/home/dev/.openlayer/workspaces/${FIXTURE_WORKSPACE_ID}/api`,
				status: 'running',
			})

			// Then the diff compares against the resolved commit, so it shows only the agent's changes
			expect(workspace?.repos.map((repo) => repo.sourceCommit)).toEqual([RESOLVED_COMMIT])
		}).pipe(Effect.provide(Path.layer)),
	)
})
