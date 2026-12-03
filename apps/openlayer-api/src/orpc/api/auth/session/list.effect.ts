import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { effectOrpcBase } from '../../../effect-base'

export const listSignInSessionsProcedure = effectOrpcBase.auth.session.list.effect(function* ({ context, errors }) {
	const identity = yield* Identity
	const sessions = yield* identity.sessions
		.list(context.auth.userId)
		.pipe(Effect.catchTag('IdentityStoreUnavailableError', () => Effect.fail(errors.SERVICE_UNAVAILABLE())))
	return sessions.map((session) => ({
		id: session.id,
		clientKind: session.clientKind,
		createdAt: session.createdAt,
		lastUsedAt: session.lastUsedAt,
		current: session.id === context.auth.credentialId,
	}))
})
