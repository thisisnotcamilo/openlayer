import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { deliverLoginGrant } from '../../../../auth/sign-in-response'
import { effectOrpcBasePublic } from '../../../effect-base'

export const completeBrowserLoginProcedure = effectOrpcBasePublic.auth.login.complete.effect(function* ({
	input,
	context,
	errors,
}) {
	const identity = yield* Identity
	const grant = yield* identity.login.completeBrowserLogin(input).pipe(
		Effect.catchTags({
			LoginRejectedError: (error) => Effect.fail(errors.LOGIN_REJECTED({ data: { reason: error.reason } })),
			IdentityProviderUnavailableError: () => Effect.fail(errors.IDENTITY_PROVIDER_UNAVAILABLE()),
			IdentityStoreUnavailableError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
		}),
	)
	return deliverLoginGrant(input.client, grant, context.resHeaders)
})
