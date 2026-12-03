/**
 * Electric Test Context Factory
 *
 * Provides a shared DB + Electric infrastructure that can support multiple proxy servers
 * for different users. This enables testing ACL scenarios where user A creates a resource
 * and user B should or should not see it based on ACL.
 *
 * The proxy app creation is injected via `createProxyApp` to avoid a circular
 * dependency on @openlayer/openlayer-electric-proxy.
 */
import { randomUUID } from 'node:crypto'

import { applicationTables } from '@openlayer/db/schema'
import { approvals } from '@openlayer/db/tables/approvals'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { diffComments } from '@openlayer/db/tables/diff-comments'
import { onlineHosts } from '@openlayer/db/tables/online-hosts'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { taskUserSettings } from '@openlayer/db/tables/task-user-settings'
import { tasks } from '@openlayer/db/tables/tasks'
import { getTableName, sql } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

import { setupLiveQuery, waitForItem, type WaitOptions } from './collection-assertions'
import {
	createDaemonApprovalsCollection,
	createDaemonWorkspaceSetupCollection,
	createDiffCommentsV2Collection,
	createEventsV2Collection,
	createHostsV3Collection,
	createSessionsByHostCollection,
	createSharedArtifactCollection,
	createSharedArtifactCommentsCollection,
	createTaskArtifactsCollection,
	createTaskOrgAclV2Collection,
	createTasksCollection,
	createTaskWorkspaceSetupForHostV2Collection,
	type LiveQueryWrapped,
	wrapWithLiveQuery,
} from './collection-factories'
import { shutdownContainers, startContainers } from './docker'
import {
	type ExternalTestServicesConfig,
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
	getExternalTestServicesElectricShapeUrl,
	verifyExternalTestServices,
} from './external-test-services'
import { migrationsFolder } from './postgres'
import { makeRowSeeders } from './row-seeders'

// =============================================================================
// Types
// =============================================================================

export type TestUser = {
	userId: string
	displayName?: string
}

/**
 * Auth context shape expected by proxy servers.
 * Matches SimpleAuthContext from openlayer-electric-proxy.
 */
export type SimpleAuthContext = {
	userId: string
	hostId?: string
}

export type TestAuthContext = SimpleAuthContext & {
	displayName?: string
}

export type ProxyServer = {
	server: { port: number; stop: () => Promise<void> }
	port: number
	authContext: TestAuthContext
	stop: () => Promise<void>
}

export type ContainerConfig = {
	postgres: { port: number; password: string }
	electric: { port: number; secret: string }
}

export type TestServiceMode = 'external' | 'docker'

export type ElectricTestContextOptions = {
	/** Factory that creates and starts a proxy server. Required. */
	createProxyApp: CreateProxyAppFn
	serviceMode?: TestServiceMode
	resetDatabase?: boolean
	ports?: { postgres?: number; electric?: number }
	/** Skip container startup (for testing the fixtures themselves) */
	skipContainers?: boolean
}

type DockerServiceRuntime = {
	mode: 'docker'
	containerConfig: ContainerConfig
	postgresContainerId: string
	electricContainerId: string
	networkName: string
	postgresDatabaseUrl: string
	electricShapeUrl: string
	electricSecret: string
}

type ExternalServiceRuntime = {
	mode: 'external'
	config: ExternalTestServicesConfig
	postgresDatabaseUrl: string
	electricShapeUrl: string
	electricSecret: string
	containerConfig: ContainerConfig
	postgresContainerId: null
	electricContainerId: null
	networkName: null
}

type TestServiceRuntime = DockerServiceRuntime | ExternalServiceRuntime

/**
 * Factory function that creates and starts a proxy server.
 * Injected by consumers to avoid circular dependency on openlayer-electric-proxy.
 */
export type CreateProxyAppFn = (config: {
	electricShapeUrl: string
	electricSecret: string
	testAuthContext: SimpleAuthContext
	db: PostgresJsDatabase
}) => { port: number | undefined; stop: () => Promise<void> }

export type ElectricSentinelResult<T> = {
	result: T
	sentinelId: string
}

type ElectricTransaction = Parameters<Parameters<PostgresJsDatabase['transaction']>[0]>[0]

/**
 * Commits a mutation and its visible sentinel atomically, then waits until
 * Electric has observed that commit before returning the mutation result.
 */
export async function withElectricSentinel<T>(
	db: PostgresJsDatabase,
	collection: LiveQueryWrapped,
	callback: (tx: ElectricTransaction) => Promise<ElectricSentinelResult<T>>,
	opts?: WaitOptions,
): Promise<T> {
	const { result, sentinelId } = await db.transaction(callback)
	await waitForItem(collection, sentinelId, opts)
	return result
}

// =============================================================================
// Factory
// =============================================================================

/**
 * Pick a random port in the ephemeral range (49152-65535) to avoid collisions
 * when tests run in parallel.
 */
function getRandomPort(): number {
	return 49152 + Math.floor(Math.random() * 16383)
}

export async function resetElectricTestDatabase(db: PostgresJsDatabase): Promise<void> {
	const tableNames = applicationTables.map((table) => getTableName(table))
	const truncateTargets = tableNames.map((name) => sql.raw(`"public"."${name}"`))

	if (truncateTargets.length > 0) {
		await db.execute(sql`TRUNCATE TABLE ${sql.join(truncateTargets, sql`, `)} RESTART IDENTITY CASCADE`)
	}

	// The truncate also empties the instance settings row that a migration inserts; code reads it without a fallback.
	await db.insert(organizationSettings).values({})
}

async function createTestServiceRuntime(opts: ElectricTestContextOptions): Promise<TestServiceRuntime> {
	const serviceMode = opts.serviceMode ?? 'external'

	if (serviceMode === 'external') {
		const config = getExternalTestServicesConfig()
		await verifyExternalTestServices(config)

		const postgresDatabaseUrl = formatPostgresDatabaseUrl(config, 'electric')
		const electricShapeUrl = getExternalTestServicesElectricShapeUrl(config)
		const postgresUrl = new URL(postgresDatabaseUrl)
		const electricShape = new URL(electricShapeUrl)

		return {
			mode: 'external',
			config,
			postgresDatabaseUrl,
			electricShapeUrl,
			electricSecret: config.electricSecret,
			containerConfig: {
				postgres: {
					port: Number(postgresUrl.port || 5432),
					password: postgresUrl.password,
				},
				electric: {
					port: Number(electricShape.port || 80),
					secret: config.electricSecret,
				},
			},
			postgresContainerId: null,
			electricContainerId: null,
			networkName: null,
		}
	}

	const containerConfig: ContainerConfig = {
		postgres: {
			port: opts?.ports?.postgres ?? getRandomPort(),
			password: randomUUID(),
		},
		electric: {
			port: opts?.ports?.electric ?? getRandomPort(),
			secret: randomUUID(),
		},
	}

	let postgresContainerId = ''
	let electricContainerId = ''
	let networkName = ''

	if (!opts?.skipContainers) {
		const result = await startContainers(containerConfig)
		postgresContainerId = result.postgresContainerId
		electricContainerId = result.electricContainerId
		networkName = result.networkName
		containerConfig.postgres.port = result.postgresPort
		containerConfig.electric.port = result.electricPort
	}

	return {
		mode: 'docker',
		containerConfig,
		postgresContainerId,
		electricContainerId,
		networkName,
		postgresDatabaseUrl: `postgresql://postgres:${containerConfig.postgres.password}@127.0.0.1:${containerConfig.postgres.port}/electric`,
		electricShapeUrl: `http://127.0.0.1:${containerConfig.electric.port}/v1/shape`,
		electricSecret: containerConfig.electric.secret,
	}
}

export async function createElectricTestContext(opts: ElectricTestContextOptions) {
	const { createProxyApp } = opts
	const serviceRuntime = await createTestServiceRuntime(opts)

	// Connect to database using actual port
	const client = postgres(serviceRuntime.postgresDatabaseUrl, { max: 5 })
	const db = drizzle(client)

	await db.execute('CREATE SCHEMA IF NOT EXISTS "drizzle";')
	await migrate(db, { migrationsFolder })

	if (opts.resetDatabase !== false) await resetElectricTestDatabase(db)

	// Server tracking
	const servers = new Map<string, ProxyServer>()

	// Collection tracking for cleanup
	const sourceCollections: Array<{ cleanup: () => Promise<void> }> = []
	const liveQueryCollections: Array<{ cleanup: () => Promise<void> }> = []

	// =============================================================================
	// Context Object
	// =============================================================================

	const context = {
		db,
		tables: {
			approvals,
			artifacts,
			onlineHosts,
			sessions,
			tasks,
			taskOrganizationAcl,
			taskUserAcl,
			taskUserSettings,
			diffComments,
		},
		withElectricSentinel: <T>(
			collection: LiveQueryWrapped,
			callback: (tx: ElectricTransaction) => Promise<ElectricSentinelResult<T>>,
			opts?: WaitOptions,
		) => withElectricSentinel(db, collection, callback, opts),
		serviceMode: serviceRuntime.mode,
		containerConfig: serviceRuntime.containerConfig,
		postgresContainerId: serviceRuntime.postgresContainerId,
		electricContainerId: serviceRuntime.electricContainerId,
		networkName: serviceRuntime.networkName,
		servers,

		// -------------------------------------------------------------------------
		// Server Management
		// -------------------------------------------------------------------------

		createProxyServer: ({ user, hostId, key }: { user: TestUser; hostId?: string; key?: string }) => {
			const serverKey = key ?? user.userId

			const existing = servers.get(serverKey)
			if (existing) {
				return existing
			}

			const authContext: TestAuthContext = {
				userId: user.userId,
				hostId,
				displayName: user.displayName,
			}

			const server = createProxyApp({
				electricShapeUrl: serviceRuntime.electricShapeUrl,
				electricSecret: serviceRuntime.electricSecret,
				testAuthContext: authContext,
				db,
			})

			const port = server.port
			if (port === undefined) throw new Error('Failed to get assigned port from server')

			const proxyServer: ProxyServer = {
				server: { port, stop: () => server.stop() },
				port,
				authContext,
				stop: async () => {
					servers.delete(serverKey)
					await server.stop()
				},
			}

			servers.set(serverKey, proxyServer)
			return proxyServer
		},

		stopAllServers: async () => {
			await Promise.all([...servers.values()].map((server) => server.stop()))
		},

		// -------------------------------------------------------------------------
		// Collection Factories (with automatic tracking for cleanup)
		// -------------------------------------------------------------------------

		createSessionsByHostCollection: async ({
			server,
			hostId,
			onError,
		}: {
			server: ProxyServer
			hostId: string
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createSessionsByHostCollection({ server, hostId, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createTasksCollection: async ({
			server,
			onError,
		}: {
			server: ProxyServer
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createTasksCollection({ server, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createEventsV2Collection: async ({
			server,
			onError,
		}: {
			server: ProxyServer
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createEventsV2Collection({ server, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createDiffCommentsV2Collection: async ({
			server,
			onError,
		}: {
			server: ProxyServer
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createDiffCommentsV2Collection({ server, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createDaemonApprovalsCollection: async ({
			server,
			onError,
		}: {
			server: ProxyServer
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createDaemonApprovalsCollection({ server, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createTaskArtifactsCollection: async ({
			server,
			taskId,
			onError,
		}: {
			server: ProxyServer
			taskId: string
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createTaskArtifactsCollection({ server, taskId, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createTaskWorkspaceSetupForHostV2Collection: async ({
			server,
			onError,
		}: {
			server: ProxyServer
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createTaskWorkspaceSetupForHostV2Collection({ server, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createDaemonWorkspaceSetupCollection: async ({
			server,
			onError,
		}: {
			server: ProxyServer
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createDaemonWorkspaceSetupCollection({ server, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createTaskOrgAclV2Collection: async ({
			server,
			onError,
		}: {
			server: ProxyServer
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createTaskOrgAclV2Collection({ server, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createHostsV3Collection: async ({
			server,
			onError,
		}: {
			server: ProxyServer
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createHostsV3Collection({ server, onError })
			const liveQueryCollection = wrapWithLiveQuery(electricCollection, (item) =>
				JSON.stringify([item.host_id, item.user_id]),
			)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createSharedArtifactCollection: async ({
			server,
			artifactId,
			shareKey,
			onError,
		}: {
			server: ProxyServer
			artifactId: string
			shareKey: string
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createSharedArtifactCollection({
				proxyPort: server.port,
				artifactId,
				shareKey,
				onError,
			})
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		createSharedArtifactCommentsCollection: async ({
			server,
			artifactId,
			shareKey,
			onError,
		}: {
			server: ProxyServer
			artifactId: string
			shareKey: string
			onError?: (err: unknown) => void
		}): Promise<LiveQueryWrapped> => {
			const electricCollection = createSharedArtifactCommentsCollection({
				proxyPort: server.port,
				artifactId,
				shareKey,
				onError,
			})
			const liveQueryCollection = wrapWithLiveQuery(electricCollection)
			await setupLiveQuery(electricCollection, liveQueryCollection)
			sourceCollections.push(electricCollection)
			liveQueryCollections.push(liveQueryCollection)
			return liveQueryCollection
		},

		...makeRowSeeders(db),

		// -------------------------------------------------------------------------
		// Cleanup
		// -------------------------------------------------------------------------

		shutdown: async () => {
			// Awaiting the servers keeps the proxy from logging after the test file ends, which Vitest reports as an error.
			await Promise.allSettled(liveQueryCollections.map((c) => c.cleanup()))
			await Promise.allSettled(sourceCollections.map((c) => c.cleanup()))
			await context.stopAllServers()
			await client.end({ timeout: 1 })

			if (serviceRuntime.mode === 'docker' && !opts?.skipContainers) {
				await shutdownContainers({
					postgresContainerId: serviceRuntime.postgresContainerId,
					electricContainerId: serviceRuntime.electricContainerId,
					networkName: serviceRuntime.networkName,
				})
			}
		},
	}

	return context
}

// =============================================================================
// Test User Helpers
// =============================================================================

/** Create a test user with a unique ID */
export function createTestUser(name?: string): TestUser {
	const id = randomUUID().slice(0, 8)
	return {
		userId: `user_${name ?? id}`,
		displayName: name ?? `Test User ${id}`,
	}
}

export type ElectricTestContext = Awaited<ReturnType<typeof createElectricTestContext>>
