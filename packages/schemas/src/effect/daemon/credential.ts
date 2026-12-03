import { Result } from 'effect'
import { Base64Url } from 'effect/encoding'
import * as Schema from 'effect/Schema'

import { DaemonIdentity } from './identity.ts'

/**
 * The daemon credential's readable identity segment, shared by the server that mints it and the
 * daemon that reads its own identity at boot:
 *
 *   olh_<base64url(JSON DaemonIdentity)>.<secret>
 *
 * The segment is unsigned. The server never trusts it: it looks the whole token up by its SHA-256,
 * so an edited segment is an unknown token. The daemon only reads the token its launcher gave it.
 */
export const DAEMON_CREDENTIAL_PREFIX = 'olh_'

// A credential minted before the server held one team carries organizationId; rejecting it marks the token as old.
const decodeDaemonIdentity = Schema.decodeUnknownSync(DaemonIdentity, { onExcessProperty: 'error' })

export function encodeDaemonCredential(identity: DaemonIdentity, secret: string): string {
	const { userId, hostId } = identity
	return `${DAEMON_CREDENTIAL_PREFIX}${Base64Url.encode(JSON.stringify({ userId, hostId }))}.${secret}`
}

/** Null when the token is not a daemon credential or its segment does not decode to a DaemonIdentity. */
export function readDaemonCredentialIdentity(token: string): DaemonIdentity | null {
	if (!token.startsWith(DAEMON_CREDENTIAL_PREFIX)) return null
	const [segment, secret] = token.slice(DAEMON_CREDENTIAL_PREFIX.length).split('.')
	if (!segment || !secret) return null
	const json = Base64Url.decodeString(segment)
	if (Result.isFailure(json)) return null
	try {
		return decodeDaemonIdentity(JSON.parse(json.success))
	} catch {
		return null
	}
}
