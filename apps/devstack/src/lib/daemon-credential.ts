import { makeIdentity } from '@openlayer/identity'
import { FakeIdentityProvider, mintCredential, seedIdentity } from '@openlayer/identity/testing'
import { drizzle } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import postgres from 'postgres'

export const DEV_DAEMON_EMAIL = 'dev-daemon@openlayer.localhost'

export interface DevDaemonCredentialRequest {
	readonly databaseUrl: string
	readonly email: string
	readonly hostId: string
}

/**
 * A daemon credential minted through the credential ledger for the person with `email`, who is
 * seeded as an active admin member when the stack database does not know them.
 * It uses the identity package's test helpers, which mint the session behind it without a login,
 * so it is for local stacks only.
 */
export async function mintDevDaemonCredential(request: DevDaemonCredentialRequest): Promise<string> {
	const client = postgres(request.databaseUrl, { max: 1, onnotice: () => {} })
	const db = drizzle(client)
	// The directory reads never reach the identity provider, so the fake one is never called.
	const { directory } = makeIdentity({ db, identityProvider: new FakeIdentityProvider() })
	const mint = Effect.gen(function* () {
		const existing = yield* directory.findUserByEmail(request.email)
		const userId =
			existing?.id ??
			(yield* seedIdentity(db, { users: [{ email: request.email, firstName: 'Dev', subject: null }] })).userIds[0]
		if (userId === undefined) return yield* Effect.die(new Error('Seeding the dev user returned no id'))
		const member = yield* directory.getMember({ userId })
		if (member === null) {
			yield* seedIdentity(db, { memberships: [{ user: userId, role: 'admin' }] })
		} else if (member.status !== 'active') {
			return yield* Effect.die(new Error(`${request.email} is ${member.status}; reactivate them first`))
		}
		const credential = yield* mintCredential(db, { kind: 'daemon', userId, hostId: request.hostId })
		return credential.token
	})
	try {
		return await Effect.runPromise(mint)
	} finally {
		await client.end({ timeout: 5 })
	}
}
