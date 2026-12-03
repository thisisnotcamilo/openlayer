import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { effectOrpcBase } from '../../../effect-base'

export const sessionMeProcedure = effectOrpcBase.auth.session.me.effect(function* ({ context, errors }) {
	const identity = yield* Identity
	const me = yield* identity.sessions
		.me(context.auth)
		.pipe(Effect.catchTag('IdentityStoreUnavailableError', () => Effect.fail(errors.SERVICE_UNAVAILABLE())))
	if (me === null)
		return yield* Effect.fail(errors.NOT_FOUND({ data: { message: 'No openlayer account for this user' } }))
	return me
})
