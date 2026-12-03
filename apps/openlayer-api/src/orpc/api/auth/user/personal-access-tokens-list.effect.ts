import { Effect } from 'effect'

import { listPersonalAccessTokens } from '../../../../auth/personal-access-tokens'
import { effectOrpcBase } from '../../../effect-base'

export const listPersonalAccessTokensProcedure = effectOrpcBase.auth.user.personalAccessTokens.list.effect(function* ({
	context,
	errors,
}) {
	const tokens = yield* listPersonalAccessTokens(context.auth).pipe(
		Effect.mapError((cause) => errors.SERVICE_UNAVAILABLE({ cause })),
	)
	return { tokens }
})
