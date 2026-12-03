import { commitWatchWatermarks } from '@openlayer/db/tables/commit-watch-watermarks'
import { and, eq, inArray } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../effects/services/postgres/postgres-db.service'
import { effectOrpcDaemonBase } from '../../effect-base'

export const getCommitWatermarksProcedure = effectOrpcDaemonBase.commits.watermark.get.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId, hostId } = context.auth

	const rows = yield* postgres
		.query(
			postgres.client
				.select({
					repo_directory: commitWatchWatermarks.repo_directory,
					last_seen_sha: commitWatchWatermarks.last_seen_sha,
				})
				.from(commitWatchWatermarks)
				.where(
					and(
						eq(commitWatchWatermarks.user_id, userId),
						eq(commitWatchWatermarks.host_id, hostId),
						inArray(commitWatchWatermarks.repo_directory, input.repoDirectories),
					),
				),
		)
		.pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	const shaByDir = new Map(rows.map((r) => [r.repo_directory, r.last_seen_sha]))

	return {
		watermarks: input.repoDirectories.map((repoDirectory) => ({
			repoDirectory,
			lastSeenSha: shaByDir.get(repoDirectory) ?? null,
		})),
	}
})

export const setCommitWatermarkProcedure = effectOrpcDaemonBase.commits.watermark.set.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { userId, hostId } = context.auth

	yield* postgres
		.query(
			postgres.client
				.insert(commitWatchWatermarks)
				.values({
					user_id: userId,
					host_id: hostId,
					repo_directory: input.repoDirectory,
					last_seen_sha: input.lastSeenSha,
				})
				.onConflictDoUpdate({
					target: [
						commitWatchWatermarks.user_id,
						commitWatchWatermarks.host_id,
						commitWatchWatermarks.repo_directory,
					],
					set: {
						last_seen_sha: input.lastSeenSha,
						updated_at: BigInt(Date.now()),
					},
				}),
		)
		.pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	return { ok: true }
})
