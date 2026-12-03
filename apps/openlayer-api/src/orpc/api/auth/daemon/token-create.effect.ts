import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { organizationPrincipalOf } from '../../../base'
import { effectOrpcBase } from '../../../effect-base'

export const createDaemonTokenProcedure = effectOrpcBase.auth.daemon.token.create.effect(function* ({
	input,
	context,
	errors,
}) {
	const identity = yield* Identity
	const issued = yield* identity.credentials
		.issue({ kind: 'daemon', mintedBy: organizationPrincipalOf(context.auth), hostId: input.hostId })
		.pipe(Effect.mapError((cause) => errors.SERVICE_UNAVAILABLE({ cause })))
	if (issued === 'host_owned_by_other_user') {
		return yield* Effect.fail(errors.FORBIDDEN({ message: 'Another user already runs a daemon on this host' }))
	}
	if (typeof issued === 'string') return yield* Effect.fail(errors.UNAUTHORIZED())
	return { token: issued.token }
})
