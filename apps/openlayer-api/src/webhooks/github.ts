import { Effect } from 'effect'
import type { Hono } from 'hono'

import type { appRuntime } from '../effects/app-runtime'
import { GitHubService } from '../effects/services/github/github.service'
import { requireEnvironment } from '../lib/environment'
import { logger as defaultLogger } from '../logger'
import { registerSignedWebhookRoute } from './signed-webhook-route'

type GitHubSetupCallbackDependencies = {
	readonly appRuntime: typeof appRuntime
	readonly logger?: Pick<typeof defaultLogger, 'info' | 'warn' | 'error'>
}

type GitHubCallbackDecision =
	| { readonly result: 'connected' }
	| { readonly result: 'unclaimed' }
	| { readonly result: 'failed'; readonly reason: 'invalid_link' | 'unavailable' }

export function registerGitHubSetupCallbackRoute(app: Hono, dependencies: GitHubSetupCallbackDependencies) {
	const routeLogger = dependencies.logger ?? defaultLogger

	app.get('/integrations/github/callback', async (context) => {
		const installationId = context.req.query('installation_id')
		const state = context.req.query('state')
		const settingsUrl = new URL('/settings/instance', requireEnvironment('APP_ORIGIN')).toString()
		const logContext = { hasInstallationId: Boolean(installationId), hasState: Boolean(state) }

		if (!installationId || !/^\d+$/.test(installationId)) {
			routeLogger.warn(logContext, 'GitHub setup callback missing a valid installation ID')
			return context.redirect(`${settingsUrl}?github_error=invalid_link`)
		}

		try {
			const decision = await dependencies.appRuntime.runPromise(
				Effect.gen(function* () {
					const github = yield* GitHubService
					const completionInput: { installationId: string; state?: string } = { installationId }
					if (state) completionInput.state = state
					return yield* github.completeInstallation(completionInput).pipe(
						Effect.map((completion): GitHubCallbackDecision => ({ result: completion.result })),
						Effect.catchTags({
							GitHubInstallStateInvalidError: () =>
								Effect.succeed({ result: 'failed', reason: 'invalid_link' } as const),
							GitHubIntegrationUnavailableError: () =>
								Effect.succeed({ result: 'failed', reason: 'unavailable' } as const),
						}),
					)
				}),
			)

			routeLogger.info({ ...logContext, result: decision.result }, 'GitHub setup callback completed')
			if (decision.result === 'connected') return context.redirect(`${settingsUrl}?github=connected`)
			if (decision.result === 'unclaimed') return context.redirect(`${settingsUrl}?github=unclaimed`)
			return context.redirect(`${settingsUrl}?github_error=${decision.reason}`)
		} catch (cause) {
			routeLogger.error({ ...logContext, cause }, 'GitHub setup callback failed unexpectedly')
			return context.redirect(`${settingsUrl}?github_error=unavailable`)
		}
	})
}

type GitHubWebhookDependencies = {
	readonly appRuntime: typeof appRuntime
	readonly logger: Pick<typeof defaultLogger, 'info' | 'warn' | 'error'>
}

export function registerGitHubWebhookRoute(app: Hono, dependencies: GitHubWebhookDependencies) {
	registerSignedWebhookRoute(app, {
		path: '/webhooks/github',
		appRuntime: dependencies.appRuntime,
		logger: dependencies.logger,
		verificationFailedMessage: 'GitHub webhook verification failed',
		malformedRequestErrorTag: 'GitHubWebhookMalformedRequestError',
		acknowledgementStatus: 202,
		verify: (request) => GitHubService.use((github) => github.verifyWebhook(request)),
		handle: (verified) => GitHubService.use((github) => github.handleWebhook(verified)),
	})
}
