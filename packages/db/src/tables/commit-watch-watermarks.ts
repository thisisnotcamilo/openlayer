import { sql } from 'drizzle-orm'
import { bigint, pgTable, text, unique } from 'drizzle-orm/pg-core'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'

/**
 * Per-(user, host, repo) resume watermark for the daemon's commit HEAD-watch. Holds the
 * last commit sha already recorded to the ledger. The watcher advances it ONLY
 * after a successful record, so on restart the catch-up scan re-derives commits
 * from `last_seen_sha`..HEAD (idempotent on the ledger's sha). No local
 * SQLite — Postgres is the sole store, watermark included.
 */
export const commitWatchWatermarks = pgTable(
	'commit_watch_watermarks',
	{
		// Several users can run daemons on one host; each daemon resumes only its own user's watch.
		user_id: text().notNull(),
		host_id: text().notNull(),
		// Local repo root path; disambiguates multi-repo / no-remote workspaces.
		repo_directory: text().notNull(),
		// Last sha already recorded for this repo; null until the first scan lands.
		last_seen_sha: text(),
		updated_at: bigint('updated_at', { mode: 'bigint' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => BigInt(Date.now()))
			.$onUpdateFn(() => BigInt(Date.now())),
	},
	(t) => [unique('commit_watch_watermarks_unique').on(t.user_id, t.host_id, t.repo_directory)],
)

export const commitWatchWatermarkSelectSchema = createSelectSchema(commitWatchWatermarks)
export const commitWatchWatermarkInsertSchema = createInsertSchema(commitWatchWatermarks)
export const commitWatchWatermarkUpdateSchema = createUpdateSchema(commitWatchWatermarks)
export type CommitWatchWatermark = typeof commitWatchWatermarks.$inferSelect
export type NewCommitWatchWatermark = typeof commitWatchWatermarks.$inferInsert
