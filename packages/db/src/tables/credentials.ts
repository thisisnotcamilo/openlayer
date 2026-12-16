import { sql } from 'drizzle-orm'
import {
	type AnyPgColumn,
	bigint,
	check,
	customType,
	index,
	pgTable,
	text,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core'
import { uuidv7 } from 'uuidv7'

import { sqlValueList } from '../utils/sql-value-list'
import { users } from './users'

/** Every secret the API issues. */
export const credentialKindValues = ['session', 'personal_access_token', 'daemon', 'launch'] as const
export type CredentialKind = (typeof credentialKindValues)[number]

/** The client a session was issued to. Each kind has its own lifetime policy. */
export const clientKindValues = ['web', 'desktop', 'cli', 'plugin', 'tui'] as const
export type ClientKind = (typeof clientKindValues)[number]

const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
	dataType: () => 'bytea',
	toDriver: (value) => Buffer.from(value),
	fromDriver: (value) => new Uint8Array(value),
})

/**
 * The credential ledger: one row per issued secret, stored only as SHA-256 of the whole token.
 * `minted_by_credential_id` is the credential that authorized the mint; revocation follows it
 * downward and a child never outlives its minter. `idle_expires_at` slides on use and
 * `expires_at` is the absolute cap. Only packages/identity reads or writes this table.
 */
export const credentials = pgTable(
	'credentials',
	{
		id: uuid()
			.primaryKey()
			.default(sql`uuidv7()`)
			.$defaultFn(() => uuidv7()),
		kind: text().$type<CredentialKind>().notNull(),
		secret_sha256: bytea().notNull(),
		user_id: text()
			.notNull()
			.references(() => users.id),
		host_id: text(),
		client_kind: text().$type<ClientKind>(),
		name: text(),
		minted_by_credential_id: uuid().references((): AnyPgColumn => credentials.id, { onDelete: 'set null' }),
		created_at: bigint({ mode: 'number' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => Date.now()),
		expires_at: bigint({ mode: 'number' }),
		idle_expires_at: bigint({ mode: 'number' }),
		last_used_at: bigint({ mode: 'number' }),
		consumed_at: bigint({ mode: 'number' }),
		revoked_at: bigint({ mode: 'number' }),
		revoked_reason: text(),
	},
	(t) => [
		uniqueIndex('credentials_secret_sha256_unique').on(t.secret_sha256),
		index('credentials_user_index').on(t.user_id),
		index('credentials_minted_by_index').on(t.minted_by_credential_id),
		index('credentials_active_daemon_host_index')
			.on(t.host_id)
			.where(sql`${t.kind} = 'daemon' AND ${t.revoked_at} IS NULL`),
		check('credentials_kind_check', sql`${t.kind} IN (${sqlValueList(credentialKindValues)})`),
		check('credentials_session_client_check', sql`(${t.kind} = 'session') = (${t.client_kind} IS NOT NULL)`),
		check('credentials_daemon_host_check', sql`(${t.kind} = 'daemon') = (${t.host_id} IS NOT NULL)`),
	],
)

export type Credential = typeof credentials.$inferSelect
