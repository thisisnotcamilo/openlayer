import type { Hono } from 'hono'

import type { appRuntime } from '../effects/app-runtime'
import { buildConnectResultUrl } from '../lib/connect-result-url'
import type { ILinearService } from '../lib/linear-service'
import { logger as defaultLogger } from '../logger'

type LinearOAuthCallbackDeps = {
	linearService: ILinearService
	appRuntime: Pick<typeof appRuntime, 'runFork'>
	logger?: Pick<typeof defaultLogger, 'info' | 'warn' | 'error'>
}

/**
 * No browser session is consulted: the one-time install-state row is the authorization, which lets
 * an unauthenticated browser complete a connect instead of parking on a spinner.
 */
export function registerLinearOAuthCallbackRoute(app: Hono, deps: LinearOAuthCallbackDeps) {
	const routeLogger = deps.logger ?? defaultLogger

	app.get('/integrations/linear/callback', async (c) => {
		const error = c.req.query('error')
		const code = c.req.query('code')
		const state = c.req.query('state')
		const logContext = {
			hasCode: Boolean(code),
			hasState: Boolean(state),
			linearError: error,
		}

		routeLogger.info(logContext, 'Linear OAuth callback received')

		if (error && !state) {
			routeLogger.warn(logContext, 'Linear OAuth callback returned an error')
			return c.redirect(buildConnectResultUrl({ provider: 'linear', client: 'ui', status: 'access_denied' }))
		}
		if (!state) {
			routeLogger.warn(logContext, 'Linear OAuth callback missing code or state')
			return c.redirect(buildConnectResultUrl({ provider: 'linear', client: 'ui', status: 'invalid_link' }))
		}

		let claim: Awaited<ReturnType<ILinearService['consumeInstallState']>>
		try {
			claim = await deps.linearService.consumeInstallState(state)
		} catch (cause) {
			routeLogger.error({ ...logContext, cause: String(cause) }, 'Linear install-state consume failed')
			return c.redirect(buildConnectResultUrl({ provider: 'linear', client: 'ui', status: 'unavailable' }))
		}

		if (!claim) {
			routeLogger.warn(logContext, 'Linear OAuth callback state was invalid, expired, or reused')
			return c.redirect(buildConnectResultUrl({ provider: 'linear', client: 'ui', status: 'invalid_link' }))
		}

		if (error) {
			routeLogger.warn(
				{ ...logContext, returnClient: claim.returnClient },
				'Linear OAuth callback returned an error',
			)
			return c.redirect(
				buildConnectResultUrl({ provider: 'linear', client: claim.returnClient, status: 'access_denied' }),
			)
		}
		if (!code) {
			routeLogger.warn(logContext, 'Linear OAuth callback missing code')
			return c.redirect(
				buildConnectResultUrl({ provider: 'linear', client: claim.returnClient, status: 'invalid_link' }),
			)
		}

		try {
			await deps.linearService.exchangeCode(claim.requestedByUserId, code)
		} catch (cause) {
			routeLogger.error({ ...logContext, cause: String(cause) }, 'Linear OAuth callback exchange failed')
			return c.redirect(
				buildConnectResultUrl({ provider: 'linear', client: claim.returnClient, status: 'auth_failed' }),
			)
		}

		routeLogger.info(
			{ ...logContext, returnClient: claim.returnClient },
			'Linear OAuth callback exchange succeeded',
		)
		return c.redirect(
			buildConnectResultUrl({ provider: 'linear', client: claim.returnClient, status: 'connected' }),
		)
	})
}
