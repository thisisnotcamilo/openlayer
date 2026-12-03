import { pgTable, text, unique } from 'drizzle-orm/pg-core'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'

export const hostAliases = pgTable(
	'host_aliases',
	{
		host_id: text().notNull(),
		user_id: text().notNull(),
		display_name: text().notNull(),
	},
	(t) => [unique('host_aliases_unique').on(t.host_id, t.user_id)],
)

export const hostAliasSelectSchema = createSelectSchema(hostAliases)
export const hostAliasInsertSchema = createInsertSchema(hostAliases)
export const hostAliasUpdateSchema = createUpdateSchema(hostAliases)
export type HostAlias = typeof hostAliases.$inferSelect
export type NewHostAlias = typeof hostAliases.$inferInsert
