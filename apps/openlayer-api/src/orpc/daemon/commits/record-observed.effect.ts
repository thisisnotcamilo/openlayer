import { commits } from '@openlayer/db/tables/commits'
import { sessions } from '@openlayer/db/tables/sessions'
import type { ObservedCommitSchema } from '@openlayer/openlayer-api-contract/daemon/commits/record-observed'
import type { CodingAgent } from '@openlayer/schemas/coding-agent'
import { and, eq, inArray } from 'drizzle-orm'
import { Effect } from 'effect'
import type z from 'zod/v4'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'
import { normalizeRepoFullName } from './normalize-repo-full-name'

type ObservedCommit = z.infer<typeof ObservedCommitSchema>

type AttributionSession = {
	id: string
	task_id: string | null
	resource_owner_user_id: string
	coding_agent: CodingAgent | null
}

/**
 * A row carries a non-'human' tier iff it carries a session resolved in this org. The session
 * trailer rides world-readable commit messages, so a public or forked repo carries other orgs'
 * session URLs; such a commit lands as an unattributed 'human' row owned by the daemon-token user.
 */
function attributionColumns(
	commit: ObservedCommit,
	sessionsById: Map<string, AttributionSession>,
	daemonUserId: string,
) {
	const session = commit.attributedSessionId !== undefined ? sessionsById.get(commit.attributedSessionId) : undefined
	if (session === undefined) {
		return {
			session_id: null,
			task_id: null,
			resource_owner_user_id: daemonUserId,
			coding_agent: null,
			attribution_method: 'human' as const,
			ai_confidence: 0,
			ai_attributed_lines: 0,
		}
	}
	return {
		session_id: session.id,
		task_id: session.task_id,
		resource_owner_user_id: session.resource_owner_user_id,
		coding_agent: session.coding_agent,
		attribution_method: commit.attributionMethod,
		ai_confidence: commit.aiConfidence,
		ai_attributed_lines: commit.aiAttributedLines,
	}
}

export const recordObservedCommitsProcedure = effectOrpcDaemonBase.commits.recordObserved.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId, hostId } = context.auth

	const result = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const attributedSessionIds = [
					...new Set(
						input.commits
							.map((commit) => commit.attributedSessionId)
							.filter((id): id is string => id !== undefined),
					),
				]

				const sessionRows = attributedSessionIds.length
					? yield* tx.query(
							tx.client
								.select({
									id: sessions.id,
									task_id: sessions.task_id,
									resource_owner_user_id: sessions.resource_owner_user_id,
									coding_agent: sessions.coding_agent,
								})
								.from(sessions)
								.where(
									and(
										inArray(sessions.id, attributedSessionIds),
										eq(sessions.created_by, userId),
										eq(sessions.host_id, hostId),
									),
								)
								.for('no key update'),
						)
					: []

				const sessionById = new Map(sessionRows.map((s) => [s.id, s]))

				// Never a batch failure: the watermark only advances after a successful record, so the
				// daemon would retry the same batch forever.
				const downgraded = input.commits.filter(
					(commit) =>
						commit.attributedSessionId !== undefined && !sessionById.has(commit.attributedSessionId),
				).length

				const inserted = yield* tx.query(
					tx.client
						.insert(commits)
						.values(
							input.commits.map((commit) => {
								return {
									...attributionColumns(commit, sessionById, userId),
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
									authored_at:
										commit.authoredAt !== undefined ? BigInt(commit.authoredAt) : undefined,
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
									attribution_algorithm_version: commit.attributionAlgorithmVersion,
								}
							}),
						)
						.onConflictDoNothing({ target: [commits.commit_sha] })
						.returning({ id: commits.id }),
				)

				return { recorded: inserted.length, downgraded }
			}),
		)
		.pipe(
			Effect.tap(({ downgraded }) =>
				downgraded > 0
					? Effect.logWarning('Observed commits referenced unresolvable sessions; downgraded to human').pipe(
							Effect.annotateLogs({ downgraded }),
						)
					: Effect.void,
			),
			Effect.tap((result) =>
				Effect.logInfo('Observed commits recorded').pipe(
					Effect.annotateLogs({
						observed: input.commits.length,
						recorded: result.recorded,
					}),
				),
			),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return { recorded: result.recorded }
})
