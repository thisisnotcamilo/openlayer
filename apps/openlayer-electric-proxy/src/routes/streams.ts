import { daemonRunsTaskSession } from '@openlayer/db/authz'
import { Effect, Option, Schema } from 'effect'
import { Hono, type Context } from 'hono'
import { StatusCodes } from 'http-status-codes'

import type { AccessRecheck, AppConfig, SimpleAuthContext } from '../app-config'
import { type DurableStreamsIncomingRequest, DurableStreamsProxy } from '../lib/effect/durable-streams-proxy.service'
import { makeProxyRuntimeConfig } from '../lib/effect/proxy-runtime-config.service'
import { logger } from '../lib/logger'
import { canDaemonWriteSession, canReadPullRequestStatus, canReadSession, canReadTask } from '../lib/queries'
import { isUuid } from '../lib/validation'
import { createAuthMiddleware, noTransformResponses, userCredentialsOnly } from '../middleware'

type StreamsEnv = { Variables: { authContext: SimpleAuthContext; recheckAccess: AccessRecheck } }

function proxyToStreamWithRuntime(config: AppConfig, url: URL, incomingRequest: DurableStreamsIncomingRequest) {
	return config.effectRuntime.runPromise(
		Effect.gen(function* () {
			const proxy = yield* DurableStreamsProxy
			return yield* proxy.proxyStreamRequest(url, incomingRequest)
		}),
	)
}

/**
 * A user reads what they can view; a daemon reads, like it writes, only what it runs, and only a
 * daemon writes. The read check is kept so the auth middleware repeats it on re-authentication.
 */
async function authorizeStreamAccess(
	c: Context<StreamsEnv>,
	checks: {
		userCanRead: (userId: string) => Promise<boolean>
		daemonRuns: (daemon: { userId: string; hostId: string }) => Promise<boolean>
	},
): Promise<boolean> {
	const { userId, hostId } = c.var.authContext
	const isReadRequest = c.req.method === 'GET' || c.req.method === 'HEAD'
	const canRead = () => (hostId === undefined ? checks.userCanRead(userId) : checks.daemonRuns({ userId, hostId }))
	const authorized = isReadRequest
		? await canRead()
		: hostId !== undefined && (await checks.daemonRuns({ userId, hostId }))
	if (authorized && isReadRequest) c.set('recheckAccess', canRead)
	return authorized
}

export function createStreamsApp(
	config: AppConfig,
	options: { readonly sessions?: boolean; readonly taskDiffs?: boolean; readonly prStatus?: boolean } = {},
) {
	const app = new Hono<StreamsEnv>()
	const { durableStreamsBaseUrl } = makeProxyRuntimeConfig(config)

	app.use(noTransformResponses)
	app.use(createAuthMiddleware(config))

	const handleSessionStream = async (c: Context<StreamsEnv>) => {
		const sessionId = c.req.param('sessionId')
		if (!sessionId || !isUuid(sessionId)) {
			return c.json({ error: 'Invalid sessionId format' }, StatusCodes.BAD_REQUEST)
		}

		const authorized = await authorizeStreamAccess(c, {
			userCanRead: (userId) => canReadSession(config.db, sessionId, userId),
			daemonRuns: (daemon) => canDaemonWriteSession(config.db, sessionId, daemon),
		})
		if (!authorized) {
			return c.json({ error: 'Forbidden' }, StatusCodes.FORBIDDEN)
		}

		const url = new URL(`${durableStreamsBaseUrl}/v1/stream/sessions/${sessionId}`)
		url.search = new URL(c.req.url).search
		logger.info('Proxying Durable Stream request', {
			sessionId,
			method: c.req.method,
			incomingUrl: c.req.url,
			upstreamUrl: url.toString(),
		})
		return proxyToStreamWithRuntime(config, url, c.req)
	}

	if (options.sessions !== false) {
		app.all('/sessions/:sessionId', handleSessionStream)
		app.all('/sessions/:sessionId/*', handleSessionStream)
	}

	const handleTaskDiffStream =
		(streamName: 'diff-files' | 'diff-patches' | 'diff-file-versions') => async (c: Context<StreamsEnv>) => {
			const taskId = c.req.param('taskId')
			if (!taskId || !isUuid(taskId)) {
				return c.json({ error: 'Invalid taskId format' }, StatusCodes.BAD_REQUEST)
			}

			const authorized = await authorizeStreamAccess(c, {
				userCanRead: (userId) => canReadTask(config.db, taskId, userId),
				daemonRuns: (daemon) => daemonRunsTaskSession(config.db, taskId, daemon),
			})
			if (!authorized) {
				return c.json({ error: 'Forbidden' }, StatusCodes.FORBIDDEN)
			}
			const url = new URL(`${durableStreamsBaseUrl}/v1/stream/tasks/${taskId}/${streamName}`)
			url.search = new URL(c.req.url).search
			logger.info('Proxying task diff stream request', {
				taskId,
				streamName,
				method: c.req.method,
				incomingUrl: c.req.url,
				upstreamUrl: url.toString(),
			})
			return proxyToStreamWithRuntime(config, url, c.req)
		}

	// `repoFullName` and `branch` may contain `/`; Hono hands them back decoded, and they are
	// re-encoded on the upstream rewrite below.
	const PrStatusStreamParams = Schema.Struct({
		repoFullName: Schema.String.check(Schema.isBetweenLength(1, 255)),
		branch: Schema.String.check(Schema.isBetweenLength(1, 255)),
	})
	const decodePrStatusStreamParams = Schema.decodeUnknownOption(PrStatusStreamParams)

	const handlePrStatusStream = async (c: Context<StreamsEnv>) => {
		const params = decodePrStatusStreamParams({
			repoFullName: c.req.param('repoFullName'),
			branch: c.req.param('branch'),
		})
		if (Option.isNone(params)) {
			return c.json({ error: 'Invalid stream parameters' }, StatusCodes.BAD_REQUEST)
		}
		const { repoFullName, branch } = params.value

		if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
			return c.json({ error: 'Forbidden' }, StatusCodes.FORBIDDEN)
		}
		const canRead = () =>
			canReadPullRequestStatus(config.db, { userId: c.var.authContext.userId, repoFullName, branch })
		if (!(await canRead())) {
			return c.json({ error: 'Forbidden' }, StatusCodes.FORBIDDEN)
		}
		c.set('recheckAccess', canRead)

		const url = new URL(
			`${durableStreamsBaseUrl}/v1/stream/github/repos/${encodeURIComponent(repoFullName)}` +
				`/branches/${encodeURIComponent(branch)}/pr-status`,
		)
		url.search = new URL(c.req.url).search
		logger.info('Proxying PR status stream request', {
			repoFullName,
			branch,
			method: c.req.method,
			incomingUrl: c.req.url,
			upstreamUrl: url.toString(),
		})
		return proxyToStreamWithRuntime(config, url, c.req)
	}

	if (options.prStatus !== false) {
		const path = '/github/repos/:repoFullName/branches/:branch/pr-status'
		app.all(path, userCredentialsOnly, handlePrStatusStream)
		app.all(`${path}/*`, userCredentialsOnly, handlePrStatusStream)
	}

	if (options.taskDiffs !== false) {
		const handleTaskDiffFilesStream = handleTaskDiffStream('diff-files')
		app.all('/tasks/:taskId/diff-files', handleTaskDiffFilesStream)
		app.all('/tasks/:taskId/diff-files/*', handleTaskDiffFilesStream)
		const handleTaskDiffPatchesStream = handleTaskDiffStream('diff-patches')
		app.all('/tasks/:taskId/diff-patches', handleTaskDiffPatchesStream)
		app.all('/tasks/:taskId/diff-patches/*', handleTaskDiffPatchesStream)
		const handleTaskDiffFileVersionsStream = handleTaskDiffStream('diff-file-versions')
		app.all('/tasks/:taskId/diff-file-versions', handleTaskDiffFileVersionsStream)
		app.all('/tasks/:taskId/diff-file-versions/*', handleTaskDiffFileVersionsStream)
	}

	return app
}
