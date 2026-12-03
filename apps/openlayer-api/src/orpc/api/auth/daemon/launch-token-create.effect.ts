import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { organizationPrincipalOf } from '../../../base'
import { effectOrpcBase } from '../../../effect-base'

export const createLaunchTokenProcedure = effectOrpcBase.auth.daemon.launchToken.create.effect(function* ({
	context,
	errors,
}) {
	const identity = yield* Identity
	const issued = yield* identity.credentials
		.issue({ kind: 'launch', mintedBy: organizationPrincipalOf(context.auth) })
		.pipe(Effect.mapError((cause) => errors.SERVICE_UNAVAILABLE({ cause })))
	if (typeof issued === 'string' || issued.expiresAt === null) return yield* Effect.fail(errors.UNAUTHORIZED())
	return { token: issued.token, expiresAt: new Date(issued.expiresAt).toISOString() }
})
