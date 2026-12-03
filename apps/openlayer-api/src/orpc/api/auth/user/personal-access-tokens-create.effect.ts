import { Identity, isSessionPrincipal } from '@openlayer/identity'
import { Effect } from 'effect'

import { listPersonalAccessTokens } from '../../../../auth/personal-access-tokens'
import { organizationPrincipalOf } from '../../../base'
import { effectOrpcBase } from '../../../effect-base'

export const createPersonalAccessTokenProcedure = effectOrpcBase.auth.user.personalAccessTokens.create.effect(
	function* ({ input, context, errors }) {
		const principal = organizationPrincipalOf(context.auth)
		if (!isSessionPrincipal(principal)) {
			return yield* Effect.fail(
				errors.FORBIDDEN({ message: 'Only a signed-in session can create a personal access token' }),
			)
		}
		const identity = yield* Identity
		const issued = yield* identity.credentials
			.issue({
				kind: 'personal_access_token',
				mintedBy: principal,
				name: input.name,
				lifetimeDays: input.expiresInDays,
			})
			.pipe(Effect.mapError((cause) => errors.SERVICE_UNAVAILABLE({ cause })))
		if (typeof issued === 'string') return yield* Effect.fail(errors.UNAUTHORIZED())
		const tokens = yield* listPersonalAccessTokens(context.auth).pipe(
			Effect.mapError((cause) => errors.SERVICE_UNAVAILABLE({ cause })),
		)
		const token = tokens.find((candidate) => candidate.id === issued.id)
		if (!token) return yield* Effect.die(new Error('A personal access token just issued is missing from the list'))
		return { token, value: issued.token }
	},
)
