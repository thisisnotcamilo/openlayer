import { pullRequests } from '@openlayer/db/tables/pull-requests'
import { sessionRepositories } from '@openlayer/db/tables/session-repositories'
import { sessions } from '@openlayer/db/tables/sessions'
import { BRANCH_ATTRIBUTION_WINDOW_MS } from '@openlayer/git-attribution'
import { and, desc, eq, gte, isNotNull, or } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { PostgresDb } from '../../../postgres/postgres-db.service'
import type { GitHubIntegrationUnavailableError } from '../../github.errors'
import { capturePullRequestFailure } from '../failure'

export interface PullRequestSessionLink {
	readonly sessionId: string | null
	readonly taskId: string | null
	readonly resourceOwnerUserId: string | null
}

export const findSessionForBranch = (input: {
	readonly repoFullName: string
	readonly branch: string
}): Effect.Effect<PullRequestSessionLink | null, GitHubIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const postgres = yield* PostgresDb
		const repoFullName = input.repoFullName.toLowerCase()
		const seenSince = BigInt((yield* Clock.currentTimeMillis) - BRANCH_ATTRIBUTION_WINDOW_MS)
		const [observed] = yield* postgres.query(
			postgres.client
				.select({
					sessionId: sessionRepositories.session_id,
					taskId: sessionRepositories.task_id,
					resourceOwnerUserId: sessions.resource_owner_user_id,
				})
				.from(sessionRepositories)
				.innerJoin(sessions, eq(sessions.id, sessionRepositories.session_id))
				.where(
					and(
						eq(sessionRepositories.repo_full_name, repoFullName),
						eq(sessionRepositories.branch, input.branch),
						gte(sessionRepositories.last_seen_at, seenSince),
					),
				)
				.orderBy(desc(sessionRepositories.last_seen_at))
				.limit(1),
		)
		if (observed) return observed

		const [recorded] = yield* postgres.query(
			postgres.client
				.select({
					sessionId: pullRequests.session_id,
					taskId: pullRequests.task_id,
					resourceOwnerUserId: pullRequests.resource_owner_user_id,
				})
				.from(pullRequests)
				.where(
					and(
						eq(pullRequests.repo_full_name, repoFullName),
						eq(pullRequests.head_ref, input.branch),
						or(isNotNull(pullRequests.session_id), isNotNull(pullRequests.task_id)),
					),
				)
				.orderBy(desc(pullRequests.updated_at))
				.limit(1),
		)
		return recorded ?? null
	}).pipe(
		Effect.catchTag('PostgresDbQueryError', capturePullRequestFailure('find_session_for_branch')),
		Effect.withSpan('github.pull_requests.find_session_for_branch', {
			attributes: {
				repo_full_name: input.repoFullName,
				branch: input.branch,
			},
		}),
	)

// Anyone who can push writes a trailer, so the name alone links nothing.
export const findSessionInRepository = (input: {
	readonly repoFullName: string
	readonly sessionId: string
}): Effect.Effect<PullRequestSessionLink | null, GitHubIntegrationUnavailableError, PostgresDb> =>
	Effect.gen(function* () {
		const postgres = yield* PostgresDb
		const [session] = yield* postgres.query(
			postgres.client
				.select({
					sessionId: sessions.id,
					taskId: sessions.task_id,
					resourceOwnerUserId: sessions.resource_owner_user_id,
				})
				.from(sessions)
				.innerJoin(sessionRepositories, eq(sessionRepositories.session_id, sessions.id))
				.where(
					and(
						eq(sessions.id, input.sessionId),
						eq(sessionRepositories.repo_full_name, input.repoFullName.toLowerCase()),
					),
				)
				.limit(1),
		)
		return session ?? null
	}).pipe(
		Effect.catchTag('PostgresDbQueryError', capturePullRequestFailure('find_session_in_repository')),
		Effect.withSpan('github.pull_requests.find_session_in_repository', {
			attributes: {
				repo_full_name: input.repoFullName,
				session_id: input.sessionId,
			},
		}),
	)
