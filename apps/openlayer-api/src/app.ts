import { sessions } from '@openlayer/db/tables/sessions'
import { tasks } from '@openlayer/db/tables/tasks'
import { allowedOriginsFromEnvironment } from '@openlayer/identity/authenticate'
import { CONTRACT_HASH } from '@openlayer/openlayer-api-contract/contract-hash'
import { Hono } from 'hono'
import { cors } from 'hono/cors'

import { getAuthContext, getDaemonAuthContext } from './auth/context'
import { db } from './db/db'
import { appRuntime } from './effects/app-runtime'
import { requireEnvironment } from './lib/environment'
import { getLinearOAuthRedirectUrl } from './lib/linear'
import { LinearService } from './lib/linear-service'
import { readOAuthClientCredentials } from './lib/oauth-client-credentials'
import { requestBodyLimit } from './lib/request-body-limit'
import { S3Service } from './lib/s3-service'
import { logger } from './logger'
import { apiHandler, daemonApiHandler } from './orpc'
import { registerGitHubSetupCallbackRoute, registerGitHubWebhookRoute } from './webhooks/github'
import { registerLinearOAuthCallbackRoute } from './webhooks/linear'
import { registerSlackInteractionsRoute, registerSlackOAuthCallbackRoute } from './webhooks/slack'

const app = new Hono()

// Must be registered before other middleware to prevent OOM from large payloads.
app.use('*', requestBodyLimit)

app.onError((err, c) => {
	logger.error(err, 'Unhandled error in request')
	return c.json({ error: 'Internal Server Error' }, 500)
})

const s3Service = new S3Service(
	requireEnvironment('S3_ARTIFACTS_BUCKET'),
	requireEnvironment('S3_ARTIFACTS_REGION', 'us-east-1'),
	process.env.S3_ARTIFACTS_ENDPOINT,
	process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
		? { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY }
		: undefined,
)

const linearService = new LinearService(readOAuthClientCredentials('LINEAR'), db, getLinearOAuthRedirectUrl())

function getRequestIp(req: Request): string | undefined {
	const forwardedFor = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
	return forwardedFor || req.headers.get('cf-connecting-ip') || undefined
}

// The web app sends its session cookie, so only allowed origins get credentialed CORS.
app.use('*', cors({ origin: [...allowedOriginsFromEnvironment(process.env)], credentials: true }))

app.get('/', async (c) => {
	try {
		await db.select({ id: sessions.id }).from(sessions).limit(20)
		await db.select({ id: tasks.id }).from(tasks).limit(20)
		return c.json({ status: 'ok', timestamp: new Date().toISOString() })
	} catch (err) {
		logger.error(err, 'Health check failed')
		return c.json({ status: 'unhealthy', error: String(err), timestamp: new Date().toISOString() }, 503)
	}
})

app.get('/health', async (c) => {
	try {
		await db.select({ id: sessions.id }).from(sessions).limit(20)
		await db.select({ id: tasks.id }).from(tasks).limit(20)
		return c.json({ status: 'ok', timestamp: new Date().toISOString() })
	} catch (err) {
		logger.error(err, 'Health check failed')
		return c.json({ status: 'unhealthy', error: String(err), timestamp: new Date().toISOString() }, 503)
	}
})

app.get('/.well-known/openlayer', (c) =>
	c.json({
		apiOrigin: requireEnvironment('OPENLAYER_API_ORIGIN', process.env.VITE_PUBLIC_OPENLAYER_API_ORIGIN),
		syncOrigin: requireEnvironment('OPENLAYER_SYNC_ORIGIN', process.env.VITE_PUBLIC_SYNC_ORIGIN),
		appOrigin: requireEnvironment('APP_ORIGIN'),
		contractHash: CONTRACT_HASH,
	}),
)

registerGitHubSetupCallbackRoute(app, { appRuntime, logger })
registerGitHubWebhookRoute(app, { appRuntime, logger })
registerLinearOAuthCallbackRoute(app, { linearService, appRuntime, logger })
registerSlackOAuthCallbackRoute(app, { appRuntime, logger })
registerSlackInteractionsRoute(app, { appRuntime, logger })

const services = {
	s3: s3Service,
	linear: linearService,
	db,
	effectRuntime: appRuntime,
}

function mountOrpcHandler<Auth extends { userId: string }>(
	prefix: '/rpc/api/v1' | '/rpc/daemon/v1',
	authenticate: (request: Request) => Promise<Auth | null>,
	handle: (
		request: Request,
		auth: Auth | null,
	) => Promise<{ matched: true; response: Response } | { matched: false; response: undefined }>,
) {
	app.use(`${prefix}/*`, async (c, next) => {
		let authContext: Auth | null
		try {
			authContext = await authenticate(c.req.raw)
		} catch {
			return c.json({ error: 'Authentication unavailable' }, 503)
		}

		const { matched, response } = await handle(c.req.raw, authContext)
		if (matched) {
			return c.newResponse(response.body, response)
		}

		await next()
	})
}

mountOrpcHandler(
	'/rpc/api/v1',
	(request) => getAuthContext(request, appRuntime),
	(request, auth) =>
		apiHandler.handle(request, {
			prefix: '/rpc/api/v1',
			context: { auth, headers: request.headers, requestIp: getRequestIp(request), services },
		}),
)

mountOrpcHandler(
	'/rpc/daemon/v1',
	(request) => getDaemonAuthContext(request, appRuntime),
	(request, auth) => daemonApiHandler.handle(request, { prefix: '/rpc/daemon/v1', context: { auth, services } }),
)

export { app }
