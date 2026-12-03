import { sql } from 'drizzle-orm'
import { bigint, check, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { uuidv7 } from 'uuidv7'

import { sqlValueList } from '../utils/sql-value-list'
import { users } from './users'

export const organizationRoleValues = ['admin', 'member'] as const
export type OrganizationRole = (typeof organizationRoleValues)[number]

/** An invitation is a membership whose status is `invited`; accepting it makes the row `active`. */
export const membershipStatusValues = ['invited', 'active', 'inactive'] as const
export type MembershipStatus = (typeof membershipStatusValues)[number]

/** Membership and invitation in one row per user. Only packages/identity writes this table. */
export const organizationMemberships = pgTable(
	'organization_memberships',
	{
		id: uuid()
			.primaryKey()
			.default(sql`uuidv7()`)
			.$defaultFn(() => uuidv7()),
		user_id: text()
			.notNull()
			.references(() => users.id),
		role: text().$type<OrganizationRole>().notNull(),
		status: text().$type<MembershipStatus>().notNull(),
		invited_by_user_id: text(),
		invitation_expires_at: bigint({ mode: 'number' }),
		created_at: bigint({ mode: 'number' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => Date.now()),
		updated_at: bigint({ mode: 'number' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => Date.now())
			.$onUpdateFn(() => Date.now()),
	},
	(t) => [
		uniqueIndex('organization_memberships_user_unique').on(t.user_id),
		check('organization_memberships_role_check', sql`${t.role} IN (${sqlValueList(organizationRoleValues)})`),
		check('organization_memberships_status_check', sql`${t.status} IN (${sqlValueList(membershipStatusValues)})`),
		check(
			'organization_memberships_invitation_check',
			sql`(${t.status} = 'invited') = (${t.invitation_expires_at} IS NOT NULL)`,
		),
	],
)

export type OrganizationMembership = typeof organizationMemberships.$inferSelect
