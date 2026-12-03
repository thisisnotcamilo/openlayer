import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { deliverLoginGrant } from '../../../../auth/sign-in-response'
import { effectOrpcBasePublic } from '../../../effect-base'

export const pollDeviceLoginProcedure = effectOrpcBasePublic.auth.device.poll.effect(function* ({
	input,
	context,
	errors,
}) {
	const identity = yield* Identity
	const outcome = yield* identity.login.pollDeviceLogin(input).pipe(
		Effect.catchTags({
			LoginRejectedError: (error) => Effect.fail(errors.LOGIN_REJECTED({ data: { reason: error.reason } })),
			IdentityProviderUnavailableError: () => Effect.fail(errors.IDENTITY_PROVIDER_UNAVAILABLE()),
			IdentityStoreUnavailableError: () => Effect.fail(errors.SERVICE_UNAVAILABLE()),
		}),
	)
	if (outcome.status !== 'complete') return outcome
	return { status: 'complete' as const, result: deliverLoginGrant(input.client, outcome.grant, context.resHeaders) }
})
