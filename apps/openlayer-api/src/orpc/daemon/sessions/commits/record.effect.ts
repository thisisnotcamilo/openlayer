import { commits } from '@openlayer/db/tables/commits'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase, tapUnexpectedFailure } from '../../../effect-base'
import { normalizeRepoFullName } from '../../commits/normalize-repo-full-name'
import { lockSessionDaemonRunsEffect } from '../../lock-session-daemon-runs'

export const recordCommitsProcedure = effectOrpcDaemonBase.sessions.commits.record.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId, hostId } = context.auth

	const recorded = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const session = yield* lockSessionDaemonRunsEffect(tx, input.sessionId, { userId, hostId }, [
					'task_id',
					'resource_owner_user_id',
					'coding_agent',
				])
				if (!session) {
					return yield* Effect.fail(errors.NOT_FOUND())
				}

				const inserted = yield* tx.query(
					tx.client
						.insert(commits)
						.values(
							input.commits.map((commit) => ({
								session_id: input.sessionId,
								task_id: session.task_id,
								resource_owner_user_id: session.resource_owner_user_id,
								coding_agent: session.coding_agent,
								commit_sha: commit.sha,
								parent_shas: commit.parentShas,
								branch: commit.branch,
								repo_remote_url: commit.repoRemoteUrl,
								repo_full_name: normalizeRepoFullName(commit.repoFullName),
								repo_directory: commit.repoDirectory,
								subject: commit.subject,
								body: commit.body,
								author_name: commit.authorName,
								author_email: commit.authorEmail,
								authored_at: commit.authoredAt !== undefined ? BigInt(commit.authoredAt) : undefined,
								committed_at: BigInt(commit.committedAt),
								additions: commit.additions,
								deletions: commit.deletions,
								files_changed: commit.filesChanged,
								file_stats: commit.fileStats,
								co_authored_by_agent: commit.coAuthoredByAgent,
								capture_algorithm_version: commit.captureAlgorithmVersion,
								change_id: commit.changeId,
								is_primary_branch: commit.isPrimaryBranch,
								author_matches_daemon_user: commit.authorMatchesDaemonUser,
							})),
						)
						.onConflictDoNothing({ target: [commits.commit_sha] })
						.returning({ id: commits.id }),
				)

				return inserted.length
			}),
		)
		.pipe(
			Effect.tap((result) =>
				Effect.logInfo('Commits recorded').pipe(
					Effect.annotateLogs({
						sessionId: input.sessionId,
						observed: input.commits.length,
						recorded: result,
					}),
				),
			),
			tapUnexpectedFailure,
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return { recorded }
})
