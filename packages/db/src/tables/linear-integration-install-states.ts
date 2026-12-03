import { sql } from 'drizzle-orm'
import { bigint, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'
import { uuidv7 } from 'uuidv7'

export const linearIntegrationInstallStates = pgTable('linear_integration_install_states', {
	id: uuid()
		.primaryKey()
		.default(sql`uuidv7()`)
		.$defaultFn(() => uuidv7()),
	state_token_hash: text('state_token_hash').notNull().unique(),
	requested_by_user_id: text('requested_by_user_id').notNull(),
	/** Which client started the flow ('ui' | 'native'; rows from the removed 'cloud' read as 'ui'); decides the result screen's primary button. */
	return_client: text('return_client').notNull(),
	expires_at: bigint('expires_at', { mode: 'bigint' }).notNull(),
	consumed_at: bigint('consumed_at', { mode: 'bigint' }),
	created_at: bigint('created_at', { mode: 'bigint' })
		.notNull()
		.default(sql`(extract(epoch from now()) * 1000)::bigint`)
		.$defaultFn(() => BigInt(Date.now())),
})

export const linearIntegrationInstallStateSelectSchema = createSelectSchema(linearIntegrationInstallStates)
export const linearIntegrationInstallStateInsertSchema = createInsertSchema(linearIntegrationInstallStates)
export const linearIntegrationInstallStateUpdateSchema = createUpdateSchema(linearIntegrationInstallStates)
export type LinearIntegrationInstallState = typeof linearIntegrationInstallStates.$inferSelect
