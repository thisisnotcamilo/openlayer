import { sql } from 'drizzle-orm'
import { bigint, check, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core'

import { sqlValueList } from '../utils/sql-value-list'

/** `disabled` is the global offboarding switch. Membership status lives in organization_memberships. */
export const userStatusValues = ['active', 'disabled'] as const
export type UserStatus = (typeof userStatusValues)[number]

/**
 * One row per person. `id` is opaque text: imported users keep their
 * exported id, so the user-id columns in other tables keep matching. `idp_subject` is the only link
 * to the identity provider, never the email. Only packages/identity writes this table.
 */
export const users = pgTable(
	'users',
	{
		id: text().primaryKey(),
		idp_subject: text(),
		email: text().notNull(),
		first_name: text(),
		last_name: text(),
		profile_picture_url: text(),
		status: text().$type<UserStatus>().notNull().default('active'),
		created_at: bigint({ mode: 'number' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => Date.now()),
		updated_at: bigint({ mode: 'number' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => Date.now())
			.$onUpdateFn(() => Date.now()),
		last_login_at: bigint({ mode: 'number' }),
	},
	(t) => [
		uniqueIndex('users_idp_subject_unique').on(t.idp_subject),
		uniqueIndex('users_email_lower_unique').on(sql`lower(${t.email})`),
		check('users_status_check', sql`${t.status} IN (${sqlValueList(userStatusValues)})`),
	],
)

export type User = typeof users.$inferSelect
