import { sessionRepositories } from '@openlayer/db/tables/session-repositories'
import { and, eq, ne } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { parseGitHubRemoteUrl } from '../../../../effects/services/github/repo-name'
import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../../effect-base'
import { lockSessionDaemonRunsEffect } from '../../lock-session-daemon-runs'

/**
 * A repository the snapshot omits keeps its rows: the daemon may simply have failed to probe that
 * checkout this cycle, and a failed probe must not read as abandoned. repo_full_name is parsed
 * here and never sent, so a report cannot claim a repository the checkout does not point at.
 */
export const reportSessionRepositoriesProcedure = effectOrpcDaemonBase.sessions.repositories.report.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId, hostId } = context.auth

	const snapshot = [...new Map(input.repositories.map((repo) => [repo.localPath, repo])).values()]

	const recorded = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				const session = yield* lockSessionDaemonRunsEffect(tx, input.sessionId, { userId, hostId }, [
					'id',
					'task_id',
				])
				if (!session) {
					return yield* Effect.fail(errors.NOT_FOUND())
				}

				const now = BigInt(yield* Clock.currentTimeMillis)

				for (const repo of snapshot) {
					const branch = repo.branch ?? null
					const remoteUrl = repo.remoteUrl ?? null
					const repoFullName = remoteUrl ? parseGitHubRemoteUrl(remoteUrl) : null

					const [row] = yield* tx.query(
						tx.client
							.insert(sessionRepositories)
							.values({
								session_id: session.id,
								task_id: session.task_id,
								host_id: hostId,
								local_path: repo.localPath,
								remote_url: remoteUrl,
								repo_full_name: repoFullName,
								branch,
								is_head: true,
								first_seen_at: now,
								last_seen_at: now,
							})
							.onConflictDoUpdate({
								target: [
									sessionRepositories.session_id,
									sessionRepositories.local_path,
									sessionRepositories.branch,
								],
								set: {
									task_id: session.task_id,
									host_id: hostId,
									remote_url: remoteUrl,
									repo_full_name: repoFullName,
									is_head: true,
									last_seen_at: now,
									updated_at: now,
								},
							})
							.returning({ id: sessionRepositories.id }),
					)

					if (!row) {
						return yield* Effect.fail(errors.INTERNAL_SERVER_ERROR())
					}

					yield* tx.query(
						tx.client
							.update(sessionRepositories)
							.set({ is_head: false, updated_at: now })
							.where(
								and(
									eq(sessionRepositories.session_id, session.id),
									eq(sessionRepositories.local_path, repo.localPath),
									ne(sessionRepositories.id, row.id),
									eq(sessionRepositories.is_head, true),
								),
							),
					)
				}

				return snapshot.length
			}),
		)
		.pipe(
			Effect.tap((count) =>
				Effect.logInfo('Session repositories reported').pipe(
					Effect.annotateLogs({
						sessionId: input.sessionId,
						hostId,
						recorded: count,
					}),
				),
			),
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return { recorded }
})
