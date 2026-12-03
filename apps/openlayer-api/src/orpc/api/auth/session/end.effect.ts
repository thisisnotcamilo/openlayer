import { Identity, IdentityProviderUnavailableError } from '@openlayer/identity'
import { Effect } from 'effect'

import { sessionCookieHeader } from '../../../../auth/sign-in-response'
import { effectOrpcBase } from '../../../effect-base'

export const endSignInSessionProcedure = effectOrpcBase.auth.session.end.effect(function* ({ input, context, errors }) {
	const { userId, via, credentialId } = context.auth
	const presentedSession = via === 'session' ? credentialId : null
	const sessionId = input.sessionId ?? presentedSession
	const identity = yield* Identity
	const ended = yield* identity.sessions
		.end({ userId, sessionId, postLogoutRedirectUri: input.postLogoutRedirectUri })
		.pipe(
			Effect.catchTag('IdentityStoreUnavailableError', () => Effect.fail(errors.SERVICE_UNAVAILABLE())),
			Effect.catchDefect((defect) =>
				defect instanceof IdentityProviderUnavailableError
					? Effect.fail(errors.IDENTITY_PROVIDER_UNAVAILABLE())
					: Effect.die(defect),
			),
		)
	if (sessionId !== null && sessionId === presentedSession) {
		context.resHeaders?.append('set-cookie', sessionCookieHeader('', 0))
	}
	return ended
})
