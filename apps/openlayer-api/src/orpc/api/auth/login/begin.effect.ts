import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { effectOrpcBasePublic } from '../../../effect-base'

export const beginBrowserLoginProcedure = effectOrpcBasePublic.auth.login.begin.effect(function* ({ input, errors }) {
	const identity = yield* Identity
	return yield* Effect.try({
		try: () => identity.login.beginBrowserLogin(input),
		catch: () => errors.IDENTITY_PROVIDER_UNAVAILABLE(),
	})
})
