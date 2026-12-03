import { type FSWatcher, watch } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import {
	ATTRIBUTION_ALGORITHM_VERSION,
	type AttributionResult,
	attributeCommit,
	JOURNAL_MAX_AGE_MS,
	listAuthorshipJournals,
	readAuthorshipJournal,
	redactCleanHumanCommit,
	removeAuthorshipJournal,
	sweepAuthorshipJournals,
} from '@openlayer/git-attribution'
import {
	COMMIT_BATCH_LIMIT,
	COMMIT_COUNTING_FIELDS,
} from '@openlayer/openlayer-api-contract/daemon/sessions/commits/record'

import type { DaemonServices } from '@/agents/claudecode/types'
import { commitAndPrTrackingCache } from '@/lib/commit-pr-tracking-settings'
import { isCommitAttributionEnabled } from '@/lib/git/commit-attribution'
import { type CollectedCommit, collectCommitsForWatch, getAddedLines } from '@/lib/git/commit-tracker'
import { tryRunGit } from '@/lib/git/run-git'
import { sessionRepoDirs } from '@/lib/git/session-repo-dirs'
import { logger } from '@/logger'

/** Git bursts many `logs/HEAD` writes per operation. */
const SCAN_DEBOUNCE_MS = 5_000
const RECONCILE_INTERVAL_MS = 30_000
const JOURNAL_SWEEP_INTERVAL_MS = 30 * 60 * 1000

// The sessions collection holds EVERY session ever run on this host, so the watcher bounds its own
// view or its per-session state grows for the daemon's whole lifetime. Finished sessions rest at
// ready_for_input forever, so status alone cannot bound it.
const ACTIVE_STATUSES = new Set([
	'launching',
	'running',
	'waiting_for_usage_limit',
	'needs_approval',
	'interrupt_requested',
	'resuming',
])
/**
 * Equal to the authorship journal's retention: as long as a session's authored-line evidence
 * exists, a human committing that work must still attribute as inferred.
 */
export const WATCH_RETENTION_MS = JOURNAL_MAX_AGE_MS

export function isWatchRelevant(
	session: { status: string; updated_at: bigint | number | null },
	nowMs: number,
	lastAgentEditAtMs?: number,
): boolean {
	if (ACTIVE_STATUSES.has(session.status)) return true
	if (lastAgentEditAtMs !== undefined && nowMs - lastAgentEditAtMs <= WATCH_RETENTION_MS) return true
	return nowMs - Number(session.updated_at ?? 0) <= WATCH_RETENTION_MS
}

export interface CommitWatcher {
	stop(): void
}

export interface CommitWatcherOptions {
	reconcileIntervalMs?: number
	scanDebounceMs?: number
	watchFn?: typeof watch
}

interface WatchedRepo {
	fsWatcher?: FSWatcher
	debounce?: ReturnType<typeof setTimeout>
}

export function startCommitWatcher(services: DaemonServices, options: CommitWatcherOptions = {}): CommitWatcher {
	const reconcileIntervalMs = options.reconcileIntervalMs ?? RECONCILE_INTERVAL_MS
	const scanDebounceMs = options.scanDebounceMs ?? SCAN_DEBOUNCE_MS
	const watchFn = options.watchFn ?? watch
	const watched = new Map<string, WatchedRepo>()
	const dirRootCache = new Map<string, string>()
	let repoRootsBySessionId = new Map<string, Set<string>>()
	let knownSessionIds = new Set<string>()
	const scanning = new Set<string>()
	const pending = new Set<string>()
	let stopped = false
	let lastJournalSweepAt = 0

	async function resolveRoot(dir: string): Promise<string | null> {
		const cached = dirRootCache.get(dir)
		if (cached !== undefined) return cached
		const root = await tryRunGit(dir, ['rev-parse', '--show-toplevel'])
		// Cache hits only: a `launching` session observed before its worktree materialized would
		// otherwise never get its repo watched.
		if (!root) return null
		dirRootCache.set(dir, root)
		return root
	}

	function unwatch(root: string): void {
		const entry = watched.get(root)
		if (!entry) return
		if (entry.debounce) clearTimeout(entry.debounce)
		entry.fsWatcher?.close()
		watched.delete(root)
	}

	async function candidatesFor(root: string): Promise<Array<{ sessionId: string; authorship: Set<string> }>> {
		const out: Array<{ sessionId: string; authorship: Set<string> }> = []
		for (const [sessionId, roots] of repoRootsBySessionId) {
			if (!roots.has(root)) continue
			const authorship = await readAuthorshipJournal(sessionId)
			if (authorship.size > 0) out.push({ sessionId, authorship })
		}
		return out
	}

	async function scanRepo(root: string): Promise<void> {
		// The gate can flip off between a scan being scheduled (debounce, `pending` coalescing)
		// and running — re-check here so an opted-out org never gets one more recordObserved.
		if (stopped || !isCommitAttributionEnabled()) return
		if (scanning.has(root)) {
			pending.add(root)
			return
		}
		scanning.add(root)
		try {
			const { watermarks } = await services.orpc.commits.watermark.get({ repoDirectories: [root] })
			const since = watermarks[0]?.lastSeenSha ?? null
			const scan = await collectCommitsForWatch(root, since)
			if (scan === null || scan.kind === 'unchanged') return
			if (scan.kind === 'held') {
				logger.warn(
					{ repo: root, watermark: scan.watermark },
					'HEAD-watch held watermark: git show failed for the entire window; retrying next scan',
				)
				return
			}
			const { commits } = scan

			if (scan.dropped > 0) {
				logger.warn(
					{ repo: root, dropped: scan.dropped, watermark: scan.watermark },
					'HEAD-watch advanced past commits beyond the forced-closure ceiling',
				)
			}
			if (scan.skipped > 0) {
				logger.warn(
					{ repo: root, skipped: scan.skipped, watermark: scan.watermark },
					'HEAD-watch skipped unparseable commits',
				)
			}

			let recorded = 0
			if (commits.length > 0) {
				const candidates = await candidatesFor(root)
				const observed: Array<
					CollectedCommit & {
						attributionMethod: AttributionResult['tier']
						attributedSessionId?: string
						aiConfidence: number
						aiAttributedLines: number
						attributionAlgorithmVersion: number
					}
				> = []
				for (const c of commits) {
					// Added-line content stays local — only the attribution verdict + counts are sent.
					const addedLines = await getAddedLines(root, c.sha)
					const result = attributeCommit({
						body: c.body,
						addedLines,
						candidates,
					})
					// The tier IS the privacy verdict: `human` ships counting fields only.
					const record = result.tier === 'human' ? redactCleanHumanCommit(c, COMMIT_COUNTING_FIELDS) : c
					observed.push({
						...record,
						attributionMethod: result.tier,
						attributedSessionId: result.sessionId,
						aiConfidence: result.confidence,
						aiAttributedLines: result.aiAttributedLines,
						attributionAlgorithmVersion: ATTRIBUTION_ALGORITHM_VERSION,
					})
				}

				for (let i = 0; i < observed.length; i += COMMIT_BATCH_LIMIT) {
					const batch = observed.slice(i, i + COMMIT_BATCH_LIMIT)
					const result = await services.orpc.commits.recordObserved({ commits: batch })
					recorded += result.recorded
				}
			}

			// Advance ONLY after a successful record: a crash before this re-derives the window, and the
			// record is idempotent on (org, sha), so nothing double-counts.
			if (scan.watermark !== since) {
				await services.orpc.commits.watermark.set({ repoDirectory: root, lastSeenSha: scan.watermark })
			}
			if (commits.length > 0) {
				logger.info({ repo: root, observed: commits.length, recorded }, 'Recorded HEAD-watch commits')
			}
		} catch (error) {
			logger.error({ repo: root, error }, 'Commit HEAD-watch scan failed')
		} finally {
			scanning.delete(root)
			if (pending.has(root)) {
				pending.delete(root)
				void scanRepo(root)
			}
		}
	}

	function scheduleScan(root: string): void {
		const entry = watched.get(root)
		if (!entry) return
		if (entry.debounce) clearTimeout(entry.debounce)
		entry.debounce = setTimeout(() => void scanRepo(root), scanDebounceMs)
	}

	async function ensureWatcher(root: string): Promise<void> {
		const existing = watched.get(root)
		if (existing?.fsWatcher) return
		const entry: WatchedRepo = existing ?? {}
		if (!existing) watched.set(root, entry)
		// The reflog may not exist until the first commit; the periodic reconcile re-attempts and polls.
		const reflogRel = await tryRunGit(root, ['rev-parse', '--git-path', 'logs/HEAD'])
		if (reflogRel) {
			const reflogPath = isAbsolute(reflogRel) ? reflogRel : join(root, reflogRel)
			try {
				const watcher = watchFn(reflogPath, () => scheduleScan(root))
				// fs.watch surfaces ASYNC failures (reflog rotated away, inotify pressure, network
				// filesystems) as 'error' EVENTS, which crash the daemon when unhandled.
				watcher.on('error', (error) => {
					logger.warn({ repo: root, error }, 'Commit HEAD-watch fs watcher died; polling until re-armed')
					try {
						watcher.close()
					} catch {}
					if (watched.get(root) === entry) entry.fsWatcher = undefined
				})
				entry.fsWatcher = watcher
			} catch {}
		}
	}

	// A member excluded by an admin must stop being collected while this daemon keeps running, so
	// the flags are re-read here rather than only at startup and session launch.
	async function refreshCommitAndPrTrackingSettings(): Promise<void> {
		try {
			commitAndPrTrackingCache.set(await services.orpc.settings.get({}))
		} catch (error) {
			logger.warn({ error }, 'Could not refresh commit and PR tracking settings; keeping the last known flags')
		}
	}

	async function sweepExpiredJournals(): Promise<void> {
		const now = Date.now()
		if (now - lastJournalSweepAt < JOURNAL_SWEEP_INTERVAL_MS) return
		lastJournalSweepAt = now
		const removed = await sweepAuthorshipJournals(JOURNAL_MAX_AGE_MS, now)
		if (removed > 0) logger.info({ removed }, 'Swept stale agent authorship journals')
	}

	async function reconcile(): Promise<void> {
		if (stopped) return
		try {
			// Runs REGARDLESS of the gate below: journals written while attribution was on must still
			// age out on a machine where the gate is now off.
			await sweepExpiredJournals()
			await refreshCommitAndPrTrackingSettings()
			// Off tears down fs watchers but PRESERVES journals: a brief off-window (settings churn)
			// must not destroy the inferred tier's evidence for sessions that are still live.
			if (!isCommitAttributionEnabled()) {
				for (const root of [...watched.keys()]) unwatch(root)
				return
			}
			const now = Date.now()
			const journalTouchedAt = await listAuthorshipJournals()
			const sessions = services.collections.sessions.toArray.filter((s) =>
				isWatchRelevant(s, now, journalTouchedAt.get(s.id)),
			)
			const activeRoots = new Set<string>()
			const currentSessionIds = new Set<string>()
			const currentDirs = new Set<string>()
			// Built into a LOCAL map and swapped in whole: a debounced scanRepo can interleave with the
			// awaits here and would mis-tier inferred commits as 'human' from a half-built mapping.
			const nextRepoRootsBySessionId = new Map<string, Set<string>>()
			const setupRows = services.collections.workspaceSetup.toArray
			for (const s of sessions) {
				currentSessionIds.add(s.id)
				const roots = new Set<string>()
				for (const dir of await sessionRepoDirs({ session: s, services, setupRows })) {
					currentDirs.add(dir)
					const root = await resolveRoot(dir)
					if (!root) continue
					roots.add(root)
					activeRoots.add(root)
				}
				if (roots.size > 0) nextRepoRootsBySessionId.set(s.id, roots)
			}

			for (const dir of [...dirRootCache.keys()]) {
				if (!currentDirs.has(dir)) dirRootCache.delete(dir)
			}

			repoRootsBySessionId = nextRepoRootsBySessionId

			// A session still present keeps its journal so a late commit can still be inferred.
			for (const sid of knownSessionIds) {
				if (!currentSessionIds.has(sid)) void removeAuthorshipJournal(sid)
			}
			knownSessionIds = currentSessionIds

			for (const root of activeRoots) {
				await ensureWatcher(root)
				void scanRepo(root)
			}
			for (const root of [...watched.keys()]) {
				if (!activeRoots.has(root)) unwatch(root)
			}
		} catch (error) {
			logger.error({ error }, 'Commit HEAD-watch reconcile failed')
		}
	}

	void reconcile()
	const interval = setInterval(() => void reconcile(), reconcileIntervalMs)

	return {
		stop() {
			stopped = true
			clearInterval(interval)
			for (const root of [...watched.keys()]) unwatch(root)
		},
	}
}
