// Public entry point `@openlayer/identity`, used by the API. package.json `exports` lists only ".",
// "./authenticate" and "./testing", so nothing outside the package reaches the ledger, the token
// codec, the membership policy or the provider adapter.

import { Context, Effect } from 'effect'

import type {
	CredentialId,
	CredentialRequest,
	CredentialRevocation,
	CredentialSummary,
	IdentityProviderUnavailableError,
	IdentityStoreUnavailableError,
	IssuedCredential,
	IssueRefusal,
	Me,
	OrganizationPrincipal,
	UserId,
} from './domain'
import { makeCredentialLedger } from './internal/credential-ledger'
import type { IdentityDatabase } from './internal/database'
import { type Directory, makeDirectory } from './internal/directory'
import type { IdentityProvider } from './internal/identity-provider'
import { type Login, makeLogin, meOf } from './internal/login'

export * from './domain'
export type { IdentityDatabase } from './internal/database'
export type { MembershipCommand } from './internal/directory'
export type { IdentityProvider } from './internal/identity-provider'
export { makeZitadelIdentityProvider, type ZitadelConfig } from './internal/zitadel'
export { administersOrganization } from './policy'

type Store = IdentityStoreUnavailableError

export interface IdentityService {
	readonly login: Login
	readonly sessions: {
		/** Null when the principal's user has no row or no active membership any more. */
		readonly me: (principal: Pick<OrganizationPrincipal, 'userId'>) => Effect.Effect<Me | null, Store>
		readonly list: (userId: UserId) => Effect.Effect<ReadonlyArray<CredentialSummary>, Store>
		/**
		 * Logout, or "sign out that device". Revokes the session and everything it minted. Returns
		 * where to send the browser to end the provider's own session. A null sessionId revokes
		 * nothing, for a caller that presented no session (a personal access token).
		 */
		readonly end: (input: {
			readonly userId: UserId
			readonly sessionId: CredentialId | null
			readonly postLogoutRedirectUri: string | null
		}) => Effect.Effect<{ readonly identityProviderLogoutUrl: string }, Store>
	}
	readonly credentials: {
		readonly issue: (request: CredentialRequest) => Effect.Effect<IssuedCredential | IssueRefusal, Store>
		readonly list: (
			userId: UserId,
			kind: 'personal_access_token' | 'daemon',
		) => Effect.Effect<ReadonlyArray<CredentialSummary>, Store>
		/** Idempotent; follows the lineage. Returns how many credentials changed to revoked. */
		readonly revoke: (target: CredentialRevocation, reason: string) => Effect.Effect<number, Store>
		/**
		 * Signs everyone out and stops every daemon: the operator's step after a restore (P3-14). Revokes
		 * every live credential, then ends every identity provider session, so a browser that kept one
		 * must enter the password again. Idempotent, so a run the provider interrupts is run again.
		 */
		readonly revokeAll: (
			reason: string,
		) => Effect.Effect<
			{ readonly credentials: number; readonly identityProviderSessions: number },
			Store | IdentityProviderUnavailableError
		>
	}
	readonly directory: Omit<Directory, 'recordLogin'>
}

/**
 * Everything the API does with identity besides authenticating a request, which is Authenticator.
 * Deliberately absent: minting a session (only login does), resolving a token (only Authenticator
 * does), and writing a user from a login (only login does).
 */
export class Identity extends Context.Service<Identity, IdentityService>()('Identity') {}

/** The ledger and the directory are the real Postgres code in production and in tests; only the provider differs. */
export function makeIdentity(input: {
	readonly db: IdentityDatabase
	readonly identityProvider: IdentityProvider
}): IdentityService {
	const ledger = makeCredentialLedger(input.db)
	const directory = makeDirectory({ ...input, ledger })
	const login = makeLogin({ identityProvider: input.identityProvider, directory, ledger })

	const me = (userId: UserId) =>
		Effect.gen(function* () {
			const member = yield* directory.getMember({ userId })
			return member?.status === 'active' ? meOf(member.user, member.role) : null
		})

	return {
		login,
		sessions: {
			me: (principal) => me(principal.userId),
			list: (userId) => ledger.list(userId, 'session'),
			end: ({ userId, sessionId, postLogoutRedirectUri }) =>
				Effect.gen(function* () {
					if (sessionId !== null) {
						yield* ledger.revoke({ credentialId: sessionId, ownerUserId: userId }, 'session_ended')
					}
					return { identityProviderLogoutUrl: input.identityProvider.logoutUrl({ postLogoutRedirectUri }) }
				}),
		},
		credentials: {
			issue: ledger.issue,
			list: ledger.list,
			revoke: ledger.revoke,
			revokeAll: (reason) =>
				Effect.gen(function* () {
					const credentials = yield* ledger.revokeAll(reason)
					return { credentials, identityProviderSessions: yield* input.identityProvider.endAllSessions }
				}),
		},
		directory,
	}
}
