import { sql } from 'drizzle-orm'
import { bigint, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'
import { uuidv7 } from 'uuidv7'

import { githubIntegrations } from './github-integrations'

export const githubIntegrationInstallStates = pgTable('github_integration_install_states', {
	id: uuid()
		.primaryKey()
		.default(sql`uuidv7()`)
		.$defaultFn(() => uuidv7()),
	state_token_hash: text('state_token_hash').notNull().unique(),
	requested_by_user_id: text('requested_by_user_id').notNull(),
	repair_connection_id: uuid().references(() => githubIntegrations.id, { onDelete: 'cascade' }),
	expires_at: bigint('expires_at', { mode: 'bigint' }).notNull(),
	consumed_at: bigint('consumed_at', { mode: 'bigint' }),
	created_at: bigint('created_at', { mode: 'bigint' })
		.notNull()
		.default(sql`(extract(epoch from now()) * 1000)::bigint`)
		.$defaultFn(() => BigInt(Date.now())),
})

export const githubIntegrationInstallStateSelectSchema = createSelectSchema(githubIntegrationInstallStates)
export const githubIntegrationInstallStateInsertSchema = createInsertSchema(githubIntegrationInstallStates)
export const githubIntegrationInstallStateUpdateSchema = createUpdateSchema(githubIntegrationInstallStates)
export type GitHubIntegrationInstallState = typeof githubIntegrationInstallStates.$inferSelect
