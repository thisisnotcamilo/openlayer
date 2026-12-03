import { readDaemonCredentialIdentity } from '@openlayer/schemas/effect/daemon/credential'
import type { DaemonIdentity as DaemonIdentityClaims } from '@openlayer/schemas/effect/daemon/identity'

import { logger } from '@/logger'

import { SYSTEMD_CREDENTIAL_NAME } from './launch-credential'

export interface LoadedDaemonIdentity {
	readonly token: string
	readonly identity: DaemonIdentityClaims
}

function readDaemonIdentityClaims(token: string): DaemonIdentityClaims {
	const claims = readDaemonCredentialIdentity(token)
	if (claims) return claims
	const error = new Error(
		'The daemon credential has no readable identity. An older openlayer release issued it, or it is not a daemon credential. Run `openlayer login` to sign in again, then launch the daemon with a new credential from `openlayer daemon credential` or a launch token.',
	)
	logger.error({ error }, 'Failed to read the daemon identity from its credential')
	throw error
}

export function loadDaemonIdentity(injectedToken: string | null): LoadedDaemonIdentity {
	if (injectedToken) {
		const claims = readDaemonIdentityClaims(injectedToken)
		logger.info('Loaded daemon identity from injected token')
		return { token: injectedToken, identity: claims }
	}

	throw new Error(
		`No daemon credential was handed over. Under systemd, load it with LoadCredential=${SYSTEMD_CREDENTIAL_NAME}:<file>; otherwise set DAEMON_IDENTITY.`,
	)
}
