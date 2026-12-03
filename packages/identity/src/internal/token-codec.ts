// The only place that knows the token format.
//
//   ols_<secret>                session
//   olp_<secret>                personal access token
//   oll_<secret>                launch token
//   olh_<identity>.<secret>     daemon credential; the identity segment is the daemon's own
//                               identity, encoded by @openlayer/schemas/effect/daemon/credential
//
// A secret is 32 random bytes in base64url. Only SHA-256 of the whole token string is stored and
// looked up, so editing a daemon's identity segment yields an unknown token. A 256-bit random
// secret needs no slow hash or pepper. Prefixes let Authenticator reject a kind an edge does not
// accept before any query, and let secret scanners recognise leaked tokens.

import { createHash, randomBytes } from 'node:crypto'

import { DAEMON_CREDENTIAL_PREFIX, encodeDaemonCredential } from '@openlayer/schemas/effect/daemon/credential'
import type { DaemonIdentity } from '@openlayer/schemas/effect/daemon/identity'

import type { CredentialKind } from '../domain'

const TOKEN_PREFIX = {
	session: 'ols_',
	personal_access_token: 'olp_',
	daemon: DAEMON_CREDENTIAL_PREFIX,
	launch: 'oll_',
} as const satisfies Record<CredentialKind, string>

const KIND_BY_PREFIX: ReadonlyMap<string, CredentialKind> = new Map(
	(Object.entries(TOKEN_PREFIX) as Array<[CredentialKind, string]>).map(([kind, prefix]) => [prefix, kind]),
)

const PREFIX_LENGTH = 4

/** Kind by prefix only; null for anything else (identity provider JWTs, vendor API keys, noise). */
export function credentialKindOf(token: string): CredentialKind | null {
	return KIND_BY_PREFIX.get(token.slice(0, PREFIX_LENGTH)) ?? null
}

export interface MintedToken {
	/** Shown to the client once. */
	readonly token: string
	readonly sha256: Uint8Array
}

export function mintToken(kind: Exclude<CredentialKind, 'daemon'>): MintedToken
export function mintToken(kind: 'daemon', identity: DaemonIdentity): MintedToken
export function mintToken(kind: CredentialKind, identity?: DaemonIdentity): MintedToken {
	const secret = randomBytes(32).toString('base64url')
	const token =
		kind === 'daemon' && identity ? encodeDaemonCredential(identity, secret) : `${TOKEN_PREFIX[kind]}${secret}`
	return { token, sha256: sha256OfToken(token) }
}

export function sha256OfToken(token: string): Uint8Array {
	return new Uint8Array(createHash('sha256').update(token).digest())
}

/** List display, derived from the row id: `olp_1a2b3c4d...`. */
export function obfuscatedCredential(kind: CredentialKind, credentialId: string): string {
	return `${TOKEN_PREFIX[kind]}${credentialId.replaceAll('-', '').slice(-8)}...`
}
