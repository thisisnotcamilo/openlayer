import {
	daemonApprovalsVisibleTo,
	daemonSessionsVisibleTo,
	daemonTaskArtifactsVisibleTo,
	daemonTasksVisibleTo,
	sessionsOnHostVisibleTo,
	sharedArtifactCommentsVisibleTo,
	sharedArtifactVisibleTo,
	taskArtifactsVisibleTo,
	tasksVisibleTo,
} from '@openlayer/db/authz'
import { approvals } from '@openlayer/db/tables/approvals'
import { artifactCommentColumnsHiddenFromPublic, artifactComments } from '@openlayer/db/tables/artifact-comments'
import { artifactColumnsHiddenFromPublic, artifacts } from '@openlayer/db/tables/artifacts'
import { sessions } from '@openlayer/db/tables/sessions'
import { tasks } from '@openlayer/db/tables/tasks'
import { getTableColumns, getTableName, type Table } from 'drizzle-orm'
import { Hono } from 'hono'
import { StatusCodes } from 'http-status-codes'

import type { AppConfig } from '../app-config'
import { isSharedArtifactAccessible, isSharedArtifactCommentAccessible } from '../lib/queries'
import { isUuid } from '../lib/validation'
import { applyWhereToUrl } from '../lib/where-builder'
import { createAuthMiddleware, daemonCredentialsOnly } from '../middleware'
import {
	buildElectricOriginUrl,
	createElectricOriginMiddleware,
	proxyElectricResponseWithRuntime,
} from './electric-origin'

export function createV1App(config: AppConfig) {
	const app = new Hono()

	app.all('/shared/artifacts/:artifactId', async (c) => {
		const shareKey = c.req.header('x-share-key')
		if (!shareKey) return c.newResponse(null, StatusCodes.UNAUTHORIZED)

		const artifactId = c.req.param('artifactId')
		if (!isUuid(artifactId)) {
			return c.json({ error: 'Invalid artifactId format' }, StatusCodes.BAD_REQUEST)
		}

		const accessible = await isSharedArtifactAccessible(config.db, artifactId, shareKey)
		if (!accessible) return c.newResponse(null, StatusCodes.NOT_FOUND)

		const electricOriginUrl = buildElectricOriginUrl(config, new URL(c.req.url))
		electricOriginUrl.searchParams.set('table', getTableName(artifacts))
		electricOriginUrl.searchParams.set('columns', PUBLIC_ARTIFACT_COLUMNS.map((name) => `"${name}"`).join(','))

		applyWhereToUrl(electricOriginUrl, sharedArtifactVisibleTo(artifactId, shareKey))

		return proxyElectricResponseWithRuntime(config, electricOriginUrl, c.req)
	})

	app.all('/shared/artifacts/:artifactId/comments', async (c) => {
		const shareKey = c.req.header('x-share-key')
		if (!shareKey) return c.newResponse(null, StatusCodes.UNAUTHORIZED)

		const artifactId = c.req.param('artifactId')
		if (!isUuid(artifactId)) {
			return c.json({ error: 'Invalid artifactId format' }, StatusCodes.BAD_REQUEST)
		}
		const accessible = await isSharedArtifactCommentAccessible(config.db, artifactId, shareKey)
		if (!accessible) return c.newResponse(null, StatusCodes.NOT_FOUND)

		const electricOriginUrl = buildElectricOriginUrl(config, new URL(c.req.url))
		electricOriginUrl.searchParams.set('table', getTableName(artifactComments))
		electricOriginUrl.searchParams.set(
			'columns',
			PUBLIC_ARTIFACT_COMMENT_COLUMNS.map((name) => `"${name}"`).join(','),
		)
		applyWhereToUrl(electricOriginUrl, sharedArtifactCommentsVisibleTo(artifactId))
		return proxyElectricResponseWithRuntime(config, electricOriginUrl, c.req)
	})

	app.use(createAuthMiddleware(config))
	app.use(createElectricOriginMiddleware(config))

	app.all('/tasks', async (c) => {
		c.var.electricOriginUrl.searchParams.set('table', getTableName(tasks))
		const { userId, hostId } = c.var.authContext
		applyWhereToUrl(
			c.var.electricOriginUrl,
			hostId ? daemonTasksVisibleTo({ userId, hostId }) : tasksVisibleTo({ userId }),
		)
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/tasks/:taskId/artifacts', async (c) => {
		const taskId = c.req.param('taskId')
		if (!taskId) throw new Error('taskId path param missing')
		if (!isUuid(taskId)) {
			return c.json({ error: 'Invalid taskId format' }, StatusCodes.BAD_REQUEST)
		}

		c.var.electricOriginUrl.searchParams.set('table', getTableName(artifacts))
		const { userId, hostId } = c.var.authContext
		applyWhereToUrl(
			c.var.electricOriginUrl,
			hostId
				? daemonTaskArtifactsVisibleTo({ userId, hostId }, taskId)
				: taskArtifactsVisibleTo({ userId }, taskId),
		)
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/sessions/:hostId', async (c) => {
		const hostId = c.req.param('hostId')
		if (!isUuid(hostId)) {
			return c.json({ error: 'Invalid hostId format' }, StatusCodes.BAD_REQUEST)
		}

		const { userId, hostId: authHostId } = c.var.authContext

		if (authHostId && authHostId !== hostId) {
			return c.json(
				{ error: 'hostId mismatch: URL parameter does not match daemon token' },
				StatusCodes.FORBIDDEN,
			)
		}

		c.var.electricOriginUrl.searchParams.set('table', getTableName(sessions))
		applyWhereToUrl(
			c.var.electricOriginUrl,
			authHostId ? daemonSessionsVisibleTo({ userId, hostId }) : sessionsOnHostVisibleTo({ userId }, hostId),
		)
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/daemon/approvals', daemonCredentialsOnly, async (c) => {
		const { userId, hostId } = c.var.authContext
		c.var.electricOriginUrl.searchParams.set('table', getTableName(approvals))
		applyWhereToUrl(c.var.electricOriginUrl, daemonApprovalsVisibleTo({ userId, hostId }))
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	return app
}

function columnsVisibleToPublic(table: Table, hidden: Record<string, true>): string[] {
	return Object.values(getTableColumns(table))
		.filter((col) => !(col.name in hidden))
		.map((col) => col.name)
}

export const PUBLIC_ARTIFACT_COLUMNS = columnsVisibleToPublic(artifacts, artifactColumnsHiddenFromPublic)
export const PUBLIC_ARTIFACT_COMMENT_COLUMNS = columnsVisibleToPublic(
	artifactComments,
	artifactCommentColumnsHiddenFromPublic,
)
