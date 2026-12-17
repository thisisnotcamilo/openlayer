import {
	daemonWorkspaceSetupsVisibleTo,
	rowsVisibleToUser,
	sessionChildRowsVisibleTo,
	type SyncAuth,
	taskArtifactCommentsVisibleTo,
	taskArtifactsVisibleTo,
	taskSessionsVisibleTo,
	userHostRowsVisibleTo,
} from '@openlayer/db/authz'
import { agentCommandDiscoveryRequests } from '@openlayer/db/tables/agent-command-discovery-requests'
import { approvals } from '@openlayer/db/tables/approvals'
import { artifactComments } from '@openlayer/db/tables/artifact-comments'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { diffComments } from '@openlayer/db/tables/diff-comments'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { providerLoginRequests } from '@openlayer/db/tables/provider-login-requests'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { taskUserSettings } from '@openlayer/db/tables/task-user-settings'
import { taskWorkspaceSetupForHost } from '@openlayer/db/tables/task-workspace-setup-for-host'
import { tasks } from '@openlayer/db/tables/tasks'
import { workspaceRepositoryStatusForUserForHost } from '@openlayer/db/tables/workspace-repository-status-for-user-for-host'
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { Hono } from 'hono'
import { StatusCodes } from 'http-status-codes'

import type { AppConfig } from '../app-config'
import { buildArtifactMetadataColumns } from '../lib/shape-columns'
import { isUuid } from '../lib/validation'
import { applyWhereToUrl } from '../lib/where-builder'
import { createAuthMiddleware, daemonCredentialsOnly, userCredentialsOnly } from '../middleware'
import { createElectricOriginMiddleware, proxyElectricResponseWithRuntime } from './electric-origin'

export function createV2App(config: AppConfig) {
	const app = new Hono()

	app.use(createAuthMiddleware(config))
	app.use(createElectricOriginMiddleware(config))

	const userShapes = [
		['/sessions', sessions],
		['/tasks', tasks],
		['/events', conversationEvents],
		['/approvals', approvals],
		['/artifact-comments', artifactComments],
		['/diff-comments', diffComments],
		['/artifacts', artifacts],
		['/hosts', onlineHosts],
		['/queued-messages', queuedMessages],
		['/task-organization-acls', taskOrganizationAcl],
		['/task-user-acls', taskUserAcl],
		['/task-user-settings', taskUserSettings],
		['/task-workspace-setup-for-host', taskWorkspaceSetupForHost],
		['/provider-login-requests', providerLoginRequests],
	] as const
	for (const [path, table] of userShapes) {
		app.all(path, userCredentialsOnly, async (c) => {
			c.var.electricOriginUrl.searchParams.set('table', getTableName(table))
			applyWhereToUrl(c.var.electricOriginUrl, rowsVisibleToUser(table, c.var.authContext))
			return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
		})
	}

	app.all('/artifacts/metadata', userCredentialsOnly, async (c) => {
		c.var.electricOriginUrl.searchParams.set('table', getTableName(artifacts))
		c.var.electricOriginUrl.searchParams.set('columns', buildArtifactMetadataColumns())
		applyWhereToUrl(c.var.electricOriginUrl, rowsVisibleToUser(artifacts, c.var.authContext))
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/daemon/workspace-repository-statuses', daemonCredentialsOnly, async (c) => {
		const { userId, hostId } = c.var.authContext
		const table = workspaceRepositoryStatusForUserForHost
		c.var.electricOriginUrl.searchParams.set('table', getTableName(table))
		applyWhereToUrl(c.var.electricOriginUrl, userHostRowsVisibleTo(table, { userId, hostId }))
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/daemon/provider-login-requests', daemonCredentialsOnly, async (c) => {
		const { userId, hostId } = c.var.authContext
		c.var.electricOriginUrl.searchParams.set('table', getTableName(providerLoginRequests))
		applyWhereToUrl(c.var.electricOriginUrl, userHostRowsVisibleTo(providerLoginRequests, { userId, hostId }))
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/daemon/agent-command-discovery-requests', daemonCredentialsOnly, async (c) => {
		const { userId, hostId } = c.var.authContext
		c.var.electricOriginUrl.searchParams.set('table', getTableName(agentCommandDiscoveryRequests))
		applyWhereToUrl(
			c.var.electricOriginUrl,
			userHostRowsVisibleTo(agentCommandDiscoveryRequests, { userId, hostId }),
		)
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/daemon/workspace-setup', daemonCredentialsOnly, async (c) => {
		const { userId, hostId } = c.var.authContext
		c.var.electricOriginUrl.searchParams.set('table', getTableName(taskWorkspaceSetupForHost))
		applyWhereToUrl(c.var.electricOriginUrl, daemonWorkspaceSetupsVisibleTo({ userId, hostId }))
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	// The id narrows the shape on the server, because Electric ignores subset filters on subquery shapes.
	const scopedShapes = [
		['/tasks/:taskId/artifacts', 'taskId', artifacts, taskArtifactsVisibleTo],
		['/tasks/:taskId/artifact-comments', 'taskId', artifactComments, taskArtifactCommentsVisibleTo],
		['/tasks/:taskId/sessions', 'taskId', sessions, taskSessionsVisibleTo],
		[
			'/sessions/:sessionId/events',
			'sessionId',
			conversationEvents,
			(auth, id) => sessionChildRowsVisibleTo(conversationEvents, auth, id),
		],
		[
			'/sessions/:sessionId/queued-messages',
			'sessionId',
			queuedMessages,
			(auth, id) => sessionChildRowsVisibleTo(queuedMessages, auth, id),
		],
		[
			'/sessions/:sessionId/approvals',
			'sessionId',
			approvals,
			(auth, id) => sessionChildRowsVisibleTo(approvals, auth, id),
		],
	] as const satisfies ReadonlyArray<readonly [string, string, Table, (auth: SyncAuth, id: string) => SQL]>
	for (const [path, param, table, visibleTo] of scopedShapes) {
		app.all(path, userCredentialsOnly, async (c) => {
			const id = c.req.param(param)
			if (!id) throw new Error(`${param} path param missing`)
			if (!isUuid(id)) {
				return c.json({ error: `Invalid ${param} format` }, StatusCodes.BAD_REQUEST)
			}

			c.var.electricOriginUrl.searchParams.set('table', getTableName(table))
			applyWhereToUrl(c.var.electricOriginUrl, visibleTo(c.var.authContext, id))
			return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
		})
	}

	return app
}
