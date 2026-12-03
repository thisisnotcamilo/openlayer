import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { effectOrpcBase } from '../../../effect-base'

export const revokeDaemonHostProcedure = effectOrpcBase.auth.daemon.hosts.revoke.effect(function* ({
	input,
	context,
	errors,
}) {
	const identity = yield* Identity
	const revokedCredentialCount = yield* identity.credentials
		.revoke({ hostId: input.hostId, ownerUserId: context.auth.userId }, 'host_revoked')
		.pipe(Effect.mapError((cause) => errors.SERVICE_UNAVAILABLE({ cause })))
	return { revokedCredentialCount }
})
