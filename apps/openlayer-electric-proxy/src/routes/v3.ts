import { rowsVisibleToUser, sessionHostsVisibleTo } from '@openlayer/db/authz'
import { agentSlashCommands } from '@openlayer/db/tables/agent-slash-commands'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { getTableName } from 'drizzle-orm'
import { Hono } from 'hono'

import type { AppConfig } from '../app-config'
import { buildAgentSlashCommandsColumns, buildOnlineHostsColumns, buildSessionHostColumns } from '../lib/shape-columns'
import { applyWhereToUrl } from '../lib/where-builder'
import { createAuthMiddleware, userCredentialsOnly } from '../middleware'
import { createElectricOriginMiddleware, proxyElectricResponseWithRuntime } from './electric-origin'

/**
 * v3 routes exist for shapes whose contract diverged from v2; v2 routes stay
 * untouched so released clients keep their expected row shapes.
 */
export function createV3App(config: AppConfig) {
	const app = new Hono()

	app.use(createAuthMiddleware(config))
	app.use(userCredentialsOnly)
	app.use(createElectricOriginMiddleware(config))

	// The caller's own registrations, with every column, as on /v2/hosts.
	app.all('/hosts', async (c) => {
		c.var.electricOriginUrl.searchParams.set('table', getTableName(onlineHosts))
		c.var.electricOriginUrl.searchParams.set('columns', buildOnlineHostsColumns())
		applyWhereToUrl(c.var.electricOriginUrl, rowsVisibleToUser(onlineHosts, c.var.authContext))
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/session-hosts', async (c) => {
		c.var.electricOriginUrl.searchParams.set('table', getTableName(onlineHosts))
		c.var.electricOriginUrl.searchParams.set('columns', buildSessionHostColumns())
		applyWhereToUrl(c.var.electricOriginUrl, sessionHostsVisibleTo(c.var.authContext))
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	app.all('/agent-slash-commands', async (c) => {
		c.var.electricOriginUrl.searchParams.set('table', getTableName(agentSlashCommands))
		c.var.electricOriginUrl.searchParams.set('columns', buildAgentSlashCommandsColumns())
		c.var.electricOriginUrl.searchParams.set('replica', 'full')
		applyWhereToUrl(c.var.electricOriginUrl, rowsVisibleToUser(agentSlashCommands, c.var.authContext))
		return proxyElectricResponseWithRuntime(config, c.var.electricOriginUrl, c.req)
	})

	return app
}
