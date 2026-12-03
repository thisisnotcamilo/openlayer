import { type CodingAgentUsageLimits, CodingAgentUsageLimitsSchema } from '@openlayer/schemas/zod/host/usage-limits'
import { type HostModelCatalog, HostModelCatalogSchema } from '@openlayer/schemas/zod/model-catalog'
import { sql } from 'drizzle-orm'
import { bigint, boolean, index, jsonb, pgEnum, pgTable, primaryKey, text } from 'drizzle-orm/pg-core'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'
import type z from 'zod/v4'

import { jsonbParser } from '../utils/jsonb-parser'
import {
	type HostMachine,
	HostMachineSchema,
	type HostProcessGroup,
	type HostStats,
	HostStatsSchema,
} from '../zodschemas/host-machine-stats'

export const onlineHostStatus = pgEnum('online_host_status', ['online', 'offline'])

export const onlineHostDistribution = pgEnum('online_host_distribution', ['cli', 'desktop'])

export const onlineHostUpdateState = pgEnum('online_host_update_state', ['requested', 'installing', 'failed'])

export const onlineHosts = pgTable(
	'online_hosts',
	{
		host_id: text().notNull(),
		user_id: text().notNull(),
		host_name: text(),
		status: onlineHostStatus().notNull().default('online'),
		/** Build version the daemon last heartbeated with; null for one built before it was sent. */
		daemon_version: text('daemon_version'),
		/** Read only by app builds that predate `capabilities`. Drop once those builds are gone. */
		reports_repositories: boolean('reports_repositories'),
		/**
		 * Capability names the daemon sent at the last heartbeat. Null for a daemon that predates the
		 * list; the app then falls back to the daemon's CLI version.
		 */
		capabilities: text('capabilities').array(),
		/**
		 * Models the host's runtimes offered at the last heartbeat, probed by the daemon. Null for
		 * a daemon that predates the probe or has not finished its first one.
		 */
		supported_models: jsonb('supported_models').$type<HostModelCatalog>(),
		/** How the daemon was installed; null for one built before it was sent. */
		distribution: onlineHostDistribution('distribution'),
		/** Whether the daemon can install a new version of itself and restart. */
		can_self_update: boolean('can_self_update'),
		update_requested_version: text('update_requested_version'),
		update_state: onlineHostUpdateState('update_state'),
		update_error: text('update_error'),
		/** Hardware and OS of the machine. Null for a daemon built before machine stats were sent. */
		machine: jsonb('machine').$type<HostMachine>(),
		/**
		 * Newest load sample, overwritten by every heartbeat. No history is kept: a consumer that
		 * wants a trend accumulates the samples it observes. Null for a daemon that cannot send it.
		 */
		stats: jsonb('stats').$type<HostStats>(),
		/**
		 * Subscription usage windows the daemon last observed for each coding agent on this host.
		 * Null until a daemon that reports them has seen a rate-limit signal.
		 */
		coding_agent_usage_limits: jsonb('coding_agent_usage_limits').$type<CodingAgentUsageLimits>(),
		last_seen: bigint('last_seen', { mode: 'bigint' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => BigInt(Date.now())),
	},
	(t) => [
		// Real PK (not just UNIQUE): Electric only allows shape column filtering
		// (e.g. the /v3/hosts shape excluding last_seen) on tables with a primary key.
		primaryKey({ name: 'online_hosts_pk', columns: [t.host_id, t.user_id] }),
		index('online_hosts_user_idx').on(t.user_id),
		index('online_hosts_status_last_seen_idx').on(t.status, t.last_seen),
	],
)

export const onlineHostSelectSchema = createSelectSchema(onlineHosts, {
	supported_models: jsonbParser(HostModelCatalogSchema.nullish()),
	machine: jsonbParser(HostMachineSchema.nullable()),
	stats: jsonbParser(HostStatsSchema.nullable()),
	coding_agent_usage_limits: jsonbParser(CodingAgentUsageLimitsSchema.nullable()),
})
/**
 * What anyone but the registering user may read of a registration: enough to show a shared session's
 * host and whether it is online or updating, and nothing about the machine, its load, or its accounts.
 */
export const sessionHostSelectSchema = onlineHostSelectSchema.pick({
	host_id: true,
	user_id: true,
	host_name: true,
	status: true,
	last_seen: true,
	update_state: true,
})
export const onlineHostInsertSchema = createInsertSchema(onlineHosts, {
	supported_models: HostModelCatalogSchema.nullable().optional(),
	machine: HostMachineSchema.nullish(),
	stats: HostStatsSchema.nullish(),
	coding_agent_usage_limits: CodingAgentUsageLimitsSchema.nullish(),
})
export const onlineHostUpdateSchema = createUpdateSchema(onlineHosts, {
	supported_models: HostModelCatalogSchema.nullable().optional(),
	machine: HostMachineSchema.nullish(),
	stats: HostStatsSchema.nullish(),
	coding_agent_usage_limits: CodingAgentUsageLimitsSchema.nullish(),
})
export type OnlineHost = typeof onlineHosts.$inferSelect
export type OnlineHostRow = z.infer<typeof onlineHostSelectSchema>
export type SessionHostRow = z.infer<typeof sessionHostSelectSchema>
export type NewOnlineHost = typeof onlineHosts.$inferInsert
export { type HostMachine, HostMachineSchema, type HostProcessGroup, type HostStats, HostStatsSchema }
