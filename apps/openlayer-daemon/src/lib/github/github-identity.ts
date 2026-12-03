import { Data, Effect } from 'effect'

import type { ORPCClient } from '@/orpc/client'

import { GithubAccess } from './github-access.service'

class GithubIdentityReportError extends Data.TaggedError('GithubIdentityReportError')<{
	cause: unknown
}> {}

export const captureGithubIdentity = (orpc: ORPCClient): Effect.Effect<void, never, GithubAccess> =>
	Effect.gen(function* () {
		const github = yield* GithubAccess
		const { login, id, email } = yield* github.fetchViewer()

		if (typeof login !== 'string' || login.length === 0 || (typeof id !== 'number' && typeof id !== 'string')) {
			yield* Effect.logWarning('GitHub viewer returned no usable login/id; skipping GitHub identity capture')
			return
		}

		yield* Effect.tryPromise({
			try: () =>
				orpc.users.setGithubIdentity({
					login,
					externalId: String(id),
					email: typeof email === 'string' && email.length > 0 ? email : undefined,
				}),
			catch: (cause) => new GithubIdentityReportError({ cause }),
		})
		yield* Effect.logInfo('Captured GitHub identity').pipe(Effect.annotateLogs({ login }))
	}).pipe(
		Effect.catchTags({
			GithubUnavailableError: () => Effect.logDebug('Skipping GitHub identity capture: no GitHub backend'),
			GithubAuthError: () => Effect.logDebug('Skipping GitHub identity capture: GitHub auth broken'),
			GithubRequestError: () => Effect.logDebug('Skipping GitHub identity capture: transient GitHub error'),
		}),
		Effect.catchCause((cause) =>
			Effect.logWarning('GitHub identity capture failed').pipe(Effect.annotateLogs({ cause })),
		),
		Effect.withSpan('github.capture_identity'),
	)
