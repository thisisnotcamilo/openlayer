import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { listPersonalAccessTokens } from '../../../../auth/personal-access-tokens'
import { effectOrpcBase } from '../../../effect-base'

export const revokePersonalAccessTokenProcedure = effectOrpcBase.auth.user.personalAccessTokens.revoke.effect(
	function* ({ input, context, errors }) {
		const identity = yield* Identity
		const unavailable = (cause: unknown) => errors.SERVICE_UNAVAILABLE({ cause })
		const tokens = yield* listPersonalAccessTokens(context.auth).pipe(Effect.mapError(unavailable))
		if (!tokens.some((token) => token.id === input.id)) {
			return yield* Effect.fail(errors.NOT_FOUND({ data: { message: 'Personal access token not found' } }))
		}
		yield* identity.credentials
			.revoke({ credentialId: input.id, ownerUserId: context.auth.userId }, 'personal_access_token_revoked')
			.pipe(Effect.mapError(unavailable))
		return { success: true }
	},
)
