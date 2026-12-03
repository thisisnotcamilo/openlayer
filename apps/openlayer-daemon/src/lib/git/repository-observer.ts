import type { DaemonServices } from '@/agents/claudecode/types'
import { isWatchRelevant } from '@/lib/git/commit-watcher'
import { tryRunGit } from '@/lib/git/run-git'
import { sessionRepoDirs, type WorkspaceSetupRows } from '@/lib/git/session-repo-dirs'
import { logger } from '@/logger'

const RECONCILE_INTERVAL_MS = 30_000
const OBSERVE_DEBOUNCE_MS = 1_000
const MAX_REPOSITORIES_PER_REPORT = 50

export interface ObservedRepository {
	localPath: string
	remoteUrl?: string
	branch?: string
}

export interface RepositoryObserver {
	observeSession(sessionId: string): Promise<void>
	stop(): void
}

export interface RepositoryObserverOptions {
	hostId: string
	reconcileIntervalMs?: number
	observeDebounceMs?: number
}

interface PendingObservation {
	timer: ReturnType<typeof setTimeout>
	promise: Promise<void>
	settle: () => void
}

function snapshotSignature(repositories: ObservedRepository[]): string {
	return JSON.stringify(
		repositories
			.map((repo) => ({
				localPath: repo.localPath,
				remoteUrl: repo.remoteUrl ?? '',
				branch: repo.branch ?? '',
			}))
			.sort((left, right) => left.localPath.localeCompare(right.localPath)),
	)
}

/**
 * Deliberately NOT gated on the commit-attribution or PR-tracking opt-ins: the panel that consumes
 * this is gated client-side and depends on this observation to link a session to its PRs.
 */
export function startRepositoryObserver(
	services: DaemonServices,
	options: RepositoryObserverOptions,
): RepositoryObserver {
	const reconcileIntervalMs = options.reconcileIntervalMs ?? RECONCILE_INTERVAL_MS
	const observeDebounceMs = options.observeDebounceMs ?? OBSERVE_DEBOUNCE_MS
	const lastReported = new Map<string, string>()
	const pending = new Map<string, PendingObservation>()
	let stopped = false
	let reconciling = false

	// The API rejects a report for a session this host does not run, and a rejected report is
	// never remembered, so reporting one would retry every cycle for as long as the session lives.
	const isOwnSession = (session: { host_id: string }): boolean => session.host_id === options.hostId

	async function probeDir(dir: string): Promise<ObservedRepository | null> {
		const root = await tryRunGit(dir, ['rev-parse', '--show-toplevel'])
		if (!root) return null
		const branch = await tryRunGit(root, ['symbolic-ref', '--short', '-q', 'HEAD'])
		const remoteUrl = await tryRunGit(root, ['remote', 'get-url', 'origin'])
		return {
			localPath: root,
			remoteUrl: remoteUrl || undefined,
			branch: branch || undefined,
		}
	}

	async function snapshotOf(
		session: { working_directory: string; task_id: string | null; host_id: string },
		setupRows: WorkspaceSetupRows,
	): Promise<ObservedRepository[]> {
		const byRoot = new Map<string, ObservedRepository>()
		for (const dir of await sessionRepoDirs({ session, services, setupRows })) {
			const repository = await probeDir(dir)
			if (!repository) continue
			if (!byRoot.has(repository.localPath)) byRoot.set(repository.localPath, repository)
		}
		return [...byRoot.values()].slice(0, MAX_REPOSITORIES_PER_REPORT)
	}

	async function report(
		session: { id: string; working_directory: string; task_id: string | null; host_id: string },
		setupRows: WorkspaceSetupRows,
	): Promise<void> {
		try {
			const repositories = await snapshotOf(session, setupRows)
			// An empty snapshot says nothing about the session's repositories — a dir that could not
			// be probed this cycle must never look like "this session works nowhere".
			if (repositories.length === 0) return
			const signature = snapshotSignature(repositories)
			if (lastReported.get(session.id) === signature) return
			const { recorded } = await services.orpc.sessions.repositories.report({
				sessionId: session.id,
				repositories,
			})
			lastReported.set(session.id, signature)
			logger.debug(
				{ sessionId: session.id, repositories: repositories.length, recorded },
				'Reported session repositories',
			)
		} catch (error) {
			logger.error({ sessionId: session.id, error }, 'Session repository observation failed')
		}
	}

	async function observeNow(sessionId: string): Promise<void> {
		if (stopped) return
		const session = services.collections.sessions.toArray.find((candidate) => candidate.id === sessionId)
		if (!session || !isOwnSession(session)) return
		await report(session, services.collections.workspaceSetup.toArray)
	}

	async function reconcile(): Promise<void> {
		if (stopped || reconciling) return
		// One cycle costs three git subprocesses per repository, each with its own timeout, so a
		// hung checkout can outlast the interval. Overlapping cycles would multiply those.
		reconciling = true
		try {
			const now = Date.now()
			const sessions = services.collections.sessions.toArray.filter(
				(session) => isOwnSession(session) && isWatchRelevant(session, now),
			)
			const live = new Set(sessions.map((session) => session.id))
			for (const sessionId of [...lastReported.keys()]) {
				if (!live.has(sessionId)) lastReported.delete(sessionId)
			}
			const setupRows = services.collections.workspaceSetup.toArray
			for (const session of sessions) await report(session, setupRows)
		} catch (error) {
			logger.error({ error }, 'Session repository reconcile failed')
		} finally {
			reconciling = false
		}
	}

	void reconcile()
	const interval = setInterval(() => void reconcile(), reconcileIntervalMs)

	return {
		observeSession(sessionId: string): Promise<void> {
			if (stopped) return Promise.resolve()
			// Calls arriving inside the debounce window join the scheduled probe instead of
			// restarting its timer, so a burst of calls can never postpone the report.
			const existing = pending.get(sessionId)
			if (existing) return existing.promise
			let settle: () => void = () => {}
			const promise = new Promise<void>((resolve) => {
				settle = resolve
			})
			const timer = setTimeout(() => {
				pending.delete(sessionId)
				void observeNow(sessionId).finally(settle)
			}, observeDebounceMs)
			pending.set(sessionId, { timer, promise, settle })
			return promise
		},
		stop() {
			stopped = true
			clearInterval(interval)
			for (const [sessionId, observation] of pending) {
				clearTimeout(observation.timer)
				pending.delete(sessionId)
				observation.settle()
			}
		},
	}
}
