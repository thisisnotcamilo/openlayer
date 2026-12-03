import { authEvents } from '@openlayer/db/tables/auth-events'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'

import { IdentityStoreUnavailableError } from '../domain'

/** The API and the Electric proxy both hand the package their postgres-js drizzle client. */
export type IdentityDatabase = PgDatabase<PostgresJsQueryResultHKT>

/** One store round trip (or one transaction body); any failure means the store is unavailable. */
export const store = <A>(run: () => PromiseLike<A>): Effect.Effect<A, IdentityStoreUnavailableError> =>
	Effect.tryPromise({ try: () => run(), catch: (cause) => new IdentityStoreUnavailableError({ cause }) })

export type AuthEvent =
	| 'login'
	| 'credential_issued'
	| 'credentials_revoked'
	| 'membership_changed'
	| 'user_disabled'
	| 'setup_link_issued'

export function recordAuthEvent(
	db: IdentityDatabase,
	input: {
		readonly event: AuthEvent
		readonly userId?: string | null
		readonly credentialId?: string | null
		readonly detail?: Record<string, unknown>
	},
): Promise<unknown> {
	return db.insert(authEvents).values({
		event: input.event,
		user_id: input.userId ?? null,
		credential_id: input.credentialId ?? null,
		detail: input.detail ?? null,
	})
}
