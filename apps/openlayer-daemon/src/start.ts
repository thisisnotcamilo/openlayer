import type { DaemonLaunchResult } from '@openlayer/schemas/effect/daemon/process-event'
import { Duration, Effect, Option } from 'effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

import { loadEffectiveSettings } from './agents/claudecode/effective-settings'
import { defaultShutdownCoordinator } from './agents/claudecode/shutdown'
import type { DaemonServices } from './agents/claudecode/types'
import { executeCodelayer } from './agents/codelayer/execute-codelayer'
import { createDaemonRuntime } from './effects/runtime'
import { createClaudeSessionExecutor } from './effects/services/claude-sessions/claude-session-executor'
import { DaemonCollections } from './effects/services/daemon-collections/daemon-collections.service'
import { DaemonInstanceAlreadyRunning, DaemonInstanceLeaseState } from './effects/services/daemon-instance-lock'
import { createFoldSessionExecutor } from './effects/services/fold-sessions/fold-session-executor'
import { HostModelCatalogSource } from './effects/services/host-model-catalog/host-model-catalog.service'
import { ProviderLogin } from './effects/services/provider-login/provider-login.service'
import { TaskDiffServiceRegistry } from './effects/services/task-diff/task-diff-service-registry.service'
import { WorkspaceSetup } from './effects/services/workspace-setup/workspace-setup.service'
import { reportAgentSlashCommands, watchAgentCommandDiscoveryRequests } from './lib/agent-commands/report'
import { type LoadedDaemonIdentity, loadDaemonIdentity } from './lib/auth'
import { commitAndPrTrackingCache } from './lib/commit-pr-tracking-settings'
import { reportEmergencyError } from './lib/emergency-error-reporter'
import { type CommitWatcher, startCommitWatcher } from './lib/git/commit-watcher'
import { type RepositoryObserver, startRepositoryObserver } from './lib/git/repository-observer'
import { captureGithubIdentity } from './lib/github/github-identity'
import { deriveHeartbeatCapabilities, startHeartbeat } from './lib/heartbeat'
import { removeCredentialEnvironment } from './lib/launch-credential'
import { pruneDaemonLogFiles } from './lib/log-pruning'
import { API_ORIGIN, SYNC_ORIGIN } from './lib/macros'
import { parentPidFrom, startOrphanDetection } from './lib/orphan-detection'
import { getShutdownExitCode } from './lib/shutdown-exit-code'
import { type ISyncService, SyncService } from './lib/sync-service'
import { createGracefulShutdown } from './lifecycle/graceful-shutdown'
import { createShutdownDeadline } from './lifecycle/shutdown-deadline'
import { installShutdownSignals } from './lifecycle/shutdown-signals'
import { createStartupShutdown } from './lifecycle/startup-shutdown'
import { logger } from './logger'
import {
	DaemonIdentityLoader,
	ManagedDaemonIdentityError,
	ManagedDaemonRuntimeLauncher,
	ManagedDaemonStartupError,
	type ManagedDaemonConfig,
	type ManagedDaemonRuntimeConfig,
	loadResolvedManagedDaemonLaunchRequestAtHostBoundary,
	runManagedDaemonStart,
} from './managed-daemon-start'
import { createDaemonORPCClient } from './orpc/client'
import { initializeSubscriptions } from './subscriptions'

const MODEL_CATALOG_FIRST_HEARTBEAT_WAIT = Duration.seconds(10)

export interface DaemonConfig {
	/** Daemon auth token (DAEMON_IDENTITY equivalent) */
	token: string
	/** Override for API_ORIGIN macro */
	apiOrigin?: string
	/** Override for SYNC_ORIGIN macro */
	syncOrigin?: string
}

export type { ManagedDaemonConfig } from './managed-daemon-start'

async function startDaemonInitialized(
	config: ManagedDaemonRuntimeConfig,
	loadedIdentity: LoadedDaemonIdentity | null,
): Promise<void> {
	const { apiOrigin, syncOrigin } = config

	void pruneDaemonLogFiles().catch((error: unknown) =>
		logger.warn({ err: error }, 'Could not prune old daemon log files'),
	)

	const identity = loadedIdentity ?? loadDaemonIdentity(config.token)

	const orpc = createDaemonORPCClient(apiOrigin, identity.token)
	logger.info('oRPC client initialized')

	let syncServiceTarget: ISyncService | undefined
	const syncService: ISyncService = {
		ensureTaskSync: (taskId, cwd) => {
			if (syncServiceTarget === undefined) return Promise.reject(new Error('Sync service is not ready'))
			return syncServiceTarget.ensureTaskSync(taskId, cwd)
		},
		shutdown: async () => {
			await syncServiceTarget?.shutdown()
		},
		getDebugState: () =>
			syncServiceTarget?.getDebugState() ?? {
				activeTaskIds: [],
				registeredTaskIds: [],
				pendingTaskIds: [],
			},
	}
	removeCredentialEnvironment()
	const daemonRuntime = createDaemonRuntime({
		orpc,
		syncOrigin,
		daemonToken: identity.token,
		devMode: config.stage === 'local',
		inheritedEnvironment: process.env,
		syncService,
		collectionConfig: {
			hostId: identity.identity.hostId,
		},
		instanceLock: {
			userId: identity.identity.userId,
			hostId: identity.identity.hostId,
			stage: config.stage,
			generationId: config.generationId,
		},
	})
	let stopHeartbeat = () => {}
	const shutdownDeadline = createShutdownDeadline({
		forceShutdown: (forceReason, signal) => {
			logger.warn({ forceReason, signal }, 'Forcing immediate daemon shutdown')
			process.exit(getShutdownExitCode())
		},
	})
	const startupShutdown = createStartupShutdown({
		deadline: shutdownDeadline,
		stopHeartbeat: () => stopHeartbeat(),
		disposeRuntime: () => daemonRuntime.dispose(),
		exit: () => process.exit(getShutdownExitCode()),
	})
	const shutdownSignals = installShutdownSignals((signal) => startupShutdown.shutdown(signal))
	// Watched from the first moment of startup: a launcher killed while the daemon starts must not
	// leave it running. Routed like the shutdown signals, to the startup shutdown until startup ends.
	let handleOrphaned = () => startupShutdown.shutdown('ORPHANED')
	const stopOrphanDetection = startOrphanDetection(
		() => handleOrphaned(),
		parentPidFrom(process.env.OPENLAYER_DAEMON_PARENT_PID),
	)
	try {
		await daemonRuntime.runPromise(
			Effect.logInfo('Daemon Effect runtime initialized').pipe(
				Effect.withSpan('daemon.runtime.initialize', { attributes: { component: 'openlayer-daemon' } }),
			),
		)
		const collections = await daemonRuntime.runPromise(
			Effect.gen(function* () {
				const daemonCollections = yield* DaemonCollections
				return yield* daemonCollections.current
			}),
		)
		syncServiceTarget = new SyncService(orpc, syncOrigin, identity.token, collections.tasks, { daemonRuntime })
		logger.debug('Collections initialized')
		daemonRuntime.runFork(
			Effect.gen(function* () {
				const workspaceSetup = yield* WorkspaceSetup
				yield* workspaceSetup.run
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.logError('Workspace setup stream stopped').pipe(Effect.annotateLogs({ cause })),
				),
			),
		)
		daemonRuntime.runFork(
			Effect.gen(function* () {
				const providerLogin = yield* ProviderLogin
				yield* providerLogin.run
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.logError('Provider login stream stopped').pipe(Effect.annotateLogs({ cause })),
				),
			),
		)
		const claudeExecutor = createClaudeSessionExecutor(daemonRuntime)
		const foldExecutor = createFoldSessionExecutor(daemonRuntime)
		const services: DaemonServices = {
			daemonRuntime,
			orpc,
			syncOrigin,
			daemonToken: identity.token,
			collections,
			shutdown: defaultShutdownCoordinator,
			syncService,
			executors: {
				claude: claudeExecutor,
				codelayer: executeCodelayer,
				fold: foldExecutor,
			},
		}

		// Register the host before any workspace or session dispatch can begin. The first beat
		// waits briefly for the model probe so the picker rarely sees a host without a catalog.
		const modelCatalogSource = await daemonRuntime.runPromise(HostModelCatalogSource)
		daemonRuntime.runFork(
			modelCatalogSource.run.pipe(
				Effect.catchCause((cause) =>
					Effect.logError('Host model catalog loop stopped').pipe(Effect.annotateLogs({ cause })),
				),
			),
		)
		await daemonRuntime.runPromise(
			modelCatalogSource.awaitFirstProbe.pipe(Effect.timeoutOption(MODEL_CATALOG_FIRST_HEARTBEAT_WAIT)),
		)
		const heartbeat = await startHeartbeat(
			daemonRuntime,
			identity.identity.hostId,
			orpc,
			deriveHeartbeatCapabilities(config),
			{
				current: () => Option.getOrUndefined(daemonRuntime.runSync(modelCatalogSource.snapshot)),
			},
		)
		stopHeartbeat = heartbeat.stop

		await daemonRuntime.runPromise(loadEffectiveSettings)

		// The identity only exists to credit merged pull requests, so it follows the org's
		// pr_tracking_enabled setting.
		if (commitAndPrTrackingCache.prTrackingEnabled()) {
			void daemonRuntime.runPromise(captureGithubIdentity(orpc))
		}

		daemonRuntime.runFork(reportAgentSlashCommands({ hostId: identity.identity.hostId }))
		daemonRuntime.runFork(
			watchAgentCommandDiscoveryRequests({
				hostId: identity.identity.hostId,
				syncOrigin,
				token: identity.token,
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.logError('Agent command discovery request stream stopped').pipe(
						Effect.annotateLogs({ cause }),
					),
				),
			),
		)

		let stopSubscriptions: () => Promise<unknown> | void = () => {}
		let commitWatcher: CommitWatcher | null = null
		let repositoryObserver: RepositoryObserver | null = null
		const shutdownDaemon = createGracefulShutdown({
			orpc,
			hostId: identity.identity.hostId,
			stopHeartbeat,
			stopOrphanDetection: () => stopOrphanDetection(),
			syncService: services.syncService,
			stopSubscriptions: () => stopSubscriptions(),
			stopCaptureSources: async () => {
				commitWatcher?.stop()
				repositoryObserver?.stop()
				await daemonRuntime.runPromise(
					Effect.gen(function* () {
						const registry = yield* TaskDiffServiceRegistry
						yield* registry.drain
					}),
				)
			},
			runtime: daemonRuntime,
		})

		const handleShutdown = (reason: string) => {
			if (!shutdownDeadline.begin(reason)) return
			void shutdownDaemon(reason)
				.catch((error) => {
					logger.error(error, 'Error while completing graceful daemon shutdown')
				})
				.finally(() => {
					shutdownDeadline.complete()
					process.exit(getShutdownExitCode())
				})
		}

		daemonRuntime.runFork(
			DaemonInstanceLeaseState.use((leaseState) => leaseState.lease.monitorCompromise).pipe(
				Effect.tapError((error) =>
					Effect.logError('Daemon instance lock was compromised').pipe(
						Effect.annotateLogs({
							lock_compromise_reason: error.reason,
							lock_path: error.lockPath,
						}),
					),
				),
				Effect.catchTag('LockCompromisedError', () =>
					Effect.sync(() => handleShutdown('INSTANCE_LOCK_COMPROMISED')),
				),
				Effect.withSpan('daemon_instance_lock.supervise_compromise'),
			),
		)

		handleOrphaned = () => handleShutdown('ORPHANED')

		if (startupShutdown.isStarted()) return startupShutdown.untilExit()
		shutdownSignals.route(handleShutdown)

		// Deliberately does NOT process.exit: there is no supervisor to restart the daemon.
		//
		// There is intentionally NO uncaughtException handler: an orphaned daemon whose
		// stdout pipe closes gets EPIPE thrown as an uncaught exception on every log
		// write, and a handler that re-logs it creates an infinite EPIPE->log->EPIPE loop
		// (observed: ~3k errors/ms, 8GB log files, 48GB memory footprint). Let uncaught
		// exceptions crash the process instead.
		process.on('unhandledRejection', (reason) => {
			logger.error(reason, { error_type: 'unhandled_rejection' })
			reportEmergencyError(reason, 'unhandled_rejection')
		})

		stopSubscriptions = initializeSubscriptions(services)

		// Started unconditionally: the watcher re-checks isCommitAttributionEnabled() on every reconcile
		// and stays inert while it is off, so an org that enables commit_tracking_enabled mid-run gets a
		// ledger without a daemon restart.
		commitWatcher = startCommitWatcher(services)
		logger.info('Commit HEAD-watch started (gated per reconcile cycle)')

		// Ungated: the pull-request panel itself is gated client-side.
		repositoryObserver = startRepositoryObserver(services, { hostId: identity.identity.hostId })
		services.repositoryObserver = repositoryObserver
		logger.info('Session repository observer started')
	} catch (error) {
		if (startupShutdown.isStarted()) return startupShutdown.untilExit()
		stopOrphanDetection()
		stopHeartbeat()
		await daemonRuntime.dispose()
		shutdownSignals.remove()
		throw error
	}
}

export async function startDaemon(config: DaemonConfig): Promise<void> {
	const apiOrigin = config.apiOrigin ?? API_ORIGIN
	const syncOrigin = config.syncOrigin ?? SYNC_ORIGIN
	if (!apiOrigin) throw new Error('API origin not configured (set OPENLAYER_API_ORIGIN or provide apiOrigin)')
	if (!syncOrigin) throw new Error('Sync origin not configured (set OPENLAYER_SYNC_ORIGIN or provide syncOrigin)')
	await startDaemonInitialized(
		{
			...config,
			apiOrigin,
			syncOrigin,
			stage: 'local',
			generationId: null,
			distribution: 'desktop',
		},
		null,
	)
}

export async function startManagedDaemon(config: ManagedDaemonConfig): Promise<DaemonLaunchResult> {
	const IdentityLoaderLive = Layer.succeed(DaemonIdentityLoader, {
		load: ({ token }) =>
			Effect.try({
				try: () => loadDaemonIdentity(token),
				catch: (cause) =>
					new ManagedDaemonIdentityError({
						cause,
						message: cause instanceof Error ? cause.message : 'Failed to load daemon identity',
					}),
			}).pipe(Effect.withSpan('managed_daemon.load_identity')),
	})
	const RuntimeLauncherLive = Layer.succeed(ManagedDaemonRuntimeLauncher, {
		launch: ({ config: runtimeConfig, identity }) =>
			Effect.tryPromise({
				try: () => startDaemonInitialized(runtimeConfig, identity),
				catch: (cause): DaemonInstanceAlreadyRunning | ManagedDaemonStartupError => {
					logger.error({ cause }, 'Managed daemon runtime adapter failed')
					if (Schema.is(DaemonInstanceAlreadyRunning)(cause)) return cause
					return new ManagedDaemonStartupError({
						cause,
						message: 'Failed to initialize daemon runtime',
					})
				},
			}).pipe(Effect.tapError(Effect.logError), Effect.withSpan('managed_daemon.launch_runtime')),
	})
	return Effect.runPromise(
		loadResolvedManagedDaemonLaunchRequestAtHostBoundary(config).pipe(
			Effect.flatMap(runManagedDaemonStart),
			Effect.provide(Layer.mergeAll(IdentityLoaderLive, RuntimeLauncherLive)),
		),
	)
}
