import { Identity } from '@openlayer/identity'
import { Effect, Exit } from 'effect'

import { apiBaseLaunchToken } from '../../../base'

export const exchangeLaunchTokenProcedure = apiBaseLaunchToken.auth.daemon.token.exchange.handler(
	async ({ input, context, errors }) => {
		const exit = await context.services.effectRuntime.runPromiseExit(
			Effect.gen(function* () {
				const identity = yield* Identity
				return yield* identity.credentials.issue({
					kind: 'daemon_from_launch',
					launchToken: input.launchToken,
					hostId: input.hostId,
				})
			}),
		)
		if (Exit.isFailure(exit)) throw errors.SERVICE_UNAVAILABLE({ cause: exit.cause })
		const issued = exit.value
		if (issued === 'host_owned_by_other_user') {
			throw errors.FORBIDDEN({ message: 'Another user already runs a daemon on this host' })
		}
		if (typeof issued === 'string') throw errors.UNAUTHORIZED()
		return { token: issued.token }
	},
)
