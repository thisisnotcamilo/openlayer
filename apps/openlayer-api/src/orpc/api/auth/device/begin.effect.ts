import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { effectOrpcBasePublic } from '../../../effect-base'

export const beginDeviceLoginProcedure = effectOrpcBasePublic.auth.device.begin.effect(function* ({ input, errors }) {
	const identity = yield* Identity
	return yield* identity.login
		.beginDeviceLogin(input.client)
		.pipe(
			Effect.catchTag('IdentityProviderUnavailableError', () =>
				Effect.fail(errors.IDENTITY_PROVIDER_UNAVAILABLE()),
			),
		)
})
