import { sql } from 'drizzle-orm'
import { bigint, index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { uuidv7 } from 'uuidv7'

/** Append-only log of logins, credential issues and revocations, and operator actions. */
export const authEvents = pgTable(
	'auth_events',
	{
		id: uuid()
			.primaryKey()
			.default(sql`uuidv7()`)
			.$defaultFn(() => uuidv7()),
		at: bigint({ mode: 'number' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => Date.now()),
		event: text().notNull(),
		user_id: text(),
		credential_id: uuid(),
		detail: jsonb(),
	},
	(t) => [index('auth_events_at_index').on(t.at)],
)
