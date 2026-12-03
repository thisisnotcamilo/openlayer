import { sql } from 'drizzle-orm'
import { bigint, boolean, check, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'
import { uuidv7 } from 'uuidv7'

export const linearIntegrations = pgTable(
	'linear_integrations',
	{
		id: uuid()
			.primaryKey()
			.default(sql`uuidv7()`)
			.$defaultFn(() => uuidv7()),
		/** Always true; its unique constraint keeps one row per server, the target of the connect upsert. */
		singleton: boolean('singleton').notNull().default(true).unique(),
		linear_organization_id: text('linear_organization_id'),
		access_token: text('access_token').notNull(),
		refresh_token: text('refresh_token').notNull(),
		token_expires_at: bigint('token_expires_at', { mode: 'bigint' }).notNull(),
		scopes: text('scopes').notNull(),
		connected_by: text('connected_by').notNull(),
		needs_reauth: boolean('needs_reauth').notNull().default(false),
		created_at: bigint('created_at', { mode: 'bigint' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => BigInt(Date.now())),
		updated_at: bigint('updated_at', { mode: 'bigint' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => BigInt(Date.now()))
			.$onUpdateFn(() => BigInt(Date.now())),
	},
	(table) => [check('linear_integrations_singleton_check', sql`${table.singleton}`)],
)

export const linearIntegrationSelectSchema = createSelectSchema(linearIntegrations)
export const linearIntegrationInsertSchema = createInsertSchema(linearIntegrations)
export const linearIntegrationUpdateSchema = createUpdateSchema(linearIntegrations)
export type LinearIntegration = typeof linearIntegrations.$inferSelect
export type NewLinearIntegration = typeof linearIntegrations.$inferInsert
