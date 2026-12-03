import { Cause, Effect, Exit } from 'effect'
import type { Hono } from 'hono'

import type { appRuntime } from '../effects/app-runtime'
import { SlackService } from '../effects/services/slack/slack.service'
import { requireEnvironment } from '../lib/environment'
import { logger as defaultLogger } from '../logger'
import { registerSignedWebhookRoute } from './signed-webhook-route'

type SlackOAuthCallbackDeps = {
	appRuntime: typeof appRuntime
	logger?: Pick<typeof defaultLogger, 'info' | 'warn' | 'error'>
}

export function registerSlackOAuthCallbackRoute(app: Hono, deps: SlackOAuthCallbackDeps) {
	const routeLogger = deps.logger ?? defaultLogger

	app.get('/integrations/slack/callback', async (c) => {
		const error = c.req.query('error')
		const code = c.req.query('code')
		const state = c.req.query('state')
		const settingsUrl = new URL('/settings/instance', requireEnvironment('APP_ORIGIN')).toString()
		const logContext = {
			hasCode: Boolean(code),
			hasState: Boolean(state),
			slackError: error,
		}

		routeLogger.info(logContext, 'Slack OAuth callback received')

		if (error) {
			routeLogger.warn(logContext, 'Slack OAuth callback returned an error')
			return c.redirect(`${settingsUrl}?slack_error=auth_failed`)
		}
		if (!code || !state) {
			routeLogger.warn(logContext, 'Slack OAuth callback missing code or state')
			return c.redirect(`${settingsUrl}?slack_error=invalid_link`)
		}

		const result = await deps.appRuntime.runPromiseExit(
			Effect.gen(function* () {
				const slack = yield* SlackService
				return yield* slack.exchangeCode({ code, state })
			}),
		)

		if (Exit.isSuccess(result)) {
			routeLogger.info(
				{ ...logContext, teamName: result.value.teamName },
				'Slack OAuth callback exchange succeeded',
			)
			return c.redirect(`${settingsUrl}?slack=connected`)
		}

		routeLogger.error(
			{ ...logContext, effectCausePretty: Cause.pretty(result.cause), cause: String(result.cause) },
			'Slack OAuth callback exchange failed',
		)

		const failure = String(result.cause)
		const reason = failure.includes('SlackInstallStateInvalidError')
			? 'invalid_link'
			: failure.includes('SlackOAuthError')
				? 'auth_failed'
				: 'unavailable'
		return c.redirect(`${settingsUrl}?slack_error=${reason}`)
	})
}

type SlackInteractionsDeps = {
	appRuntime: typeof appRuntime
	logger: Pick<typeof defaultLogger, 'info' | 'warn' | 'error'>
}

/** Slack posts here for every interactive component click, even URL-only buttons, and expects a 200 within 3 seconds. */
export function registerSlackInteractionsRoute(app: Hono, deps: SlackInteractionsDeps) {
	registerSignedWebhookRoute(app, {
		path: '/webhooks/slack/interactions',
		appRuntime: deps.appRuntime,
		logger: deps.logger,
		verificationFailedMessage: 'Slack interaction verification failed',
		malformedRequestErrorTag: 'SlackWebhookMalformedRequestError',
		acknowledgementStatus: 200,
		verify: (request) => SlackService.use((slack) => slack.verifyInteractionRequest(request)),
		handle: (payload) => SlackService.use((slack) => slack.handleInteractionPayload(payload)),
	})
}
