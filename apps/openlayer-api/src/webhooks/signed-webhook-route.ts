import { Cause, type Effect, Exit, Option, Predicate } from 'effect'
import type { Hono } from 'hono'

import type { AppRuntime, AppRuntimeServices } from '../effects/app-runtime'
import type { logger as defaultLogger } from '../logger'

type SignedWebhookRoute<Verified, VerificationError, HandlerError> = {
	readonly path: string
	readonly appRuntime: AppRuntime
	readonly logger: Pick<typeof defaultLogger, 'warn'>
	readonly verificationFailedMessage: string
	readonly malformedRequestErrorTag: string
	readonly acknowledgementStatus: 200 | 202
	readonly verify: (request: {
		rawBody: string
		headers: Headers
	}) => Effect.Effect<Verified, VerificationError, AppRuntimeServices>
	readonly handle: (verified: Verified) => Effect.Effect<void, HandlerError, AppRuntimeServices>
}

/** Any non-2xx is a rejection to the sender, so a 400 and a 401 differ only for our logs. */
function statusForVerificationFailure(
	cause: Cause.Cause<unknown>,
	malformedRequestErrorTag: string,
): { status: 400 | 401; errorTag: string } {
	const error = Option.getOrUndefined(Cause.findErrorOption(cause))
	if (!error || typeof error !== 'object' || !('_tag' in error) || typeof error._tag !== 'string') {
		return { status: 400, errorTag: 'UnknownError' }
	}
	const status: 400 | 401 = Predicate.isTagged(error, malformedRequestErrorTag) ? 400 : 401
	return { status, errorTag: error._tag }
}

/**
 * Verifies the signature over the raw body before acknowledging, then forks the handler so the
 * acknowledgement is immune to its outcome and the sender does not retry a processing failure.
 * Verification failures are attacker-triggerable, so they are logged at warn level, not error.
 */
export function registerSignedWebhookRoute<Verified, VerificationError, HandlerError>(
	app: Hono,
	route: SignedWebhookRoute<Verified, VerificationError, HandlerError>,
) {
	app.post(route.path, async (context) => {
		const rawBody = await context.req.raw.text()

		const verification = await route.appRuntime.runPromiseExit(
			route.verify({ rawBody, headers: context.req.raw.headers }),
		)

		if (Exit.isFailure(verification)) {
			const { status, errorTag } = statusForVerificationFailure(
				verification.cause,
				route.malformedRequestErrorTag,
			)
			route.logger.warn({ status, error: errorTag }, route.verificationFailedMessage)
			return context.json({ error: 'invalid_request' }, status)
		}

		route.appRuntime.runFork(route.handle(verification.value))

		return context.json({ ok: true }, route.acknowledgementStatus)
	})
}
