// Small helpers a session-side client needs on disk and in time: JSON files written atomically, a
// lock file shared across processes, an unref'd sleep, and a best-effort log file.

import { randomUUID } from 'node:crypto'
import { appendFile, link, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err)
}

/** Waits ms without keeping the process alive. An abort ends the wait early, without an error. */
export function sleepUnref(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer)
			signal?.removeEventListener('abort', done)
			resolve()
		}
		const timer = setTimeout(done, ms)
		timer.unref()
		if (signal?.aborted) done()
		else signal?.addEventListener('abort', done, { once: true })
	})
}

export async function readJsonFile<T>(path: string): Promise<T | null> {
	try {
		return JSON.parse(await readFile(path, 'utf8')) as T
	} catch {
		return null
	}
}

export async function writeJsonFileAtomic(path: string, data: unknown): Promise<void> {
	await mkdir(dirname(path), { recursive: true, mode: 0o700 })
	const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`
	await writeFile(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
	await rename(tmp, path)
}

/** A lock older than this was left by a crash. */
const LOCK_STALE_MS = 30_000
const LOCK_TIMEOUT_MS = 15_000
const LOCK_POLL_MS = 100

/** Runs fn holding a lock file, across processes. */
export async function withFileLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
	await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 })
	const start = Date.now()
	while (!(await createLock(lockPath))) {
		const info = await stat(lockPath).catch(() => null)
		const age = Date.now() - (info?.mtimeMs ?? Date.now())
		if (age > LOCK_STALE_MS || (await holderGone(lockPath))) await unlink(lockPath).catch(() => {})
		else if (Date.now() - start > LOCK_TIMEOUT_MS) throw new Error(`openlayer: lock timed out: ${lockPath}`)
		else await sleepUnref(LOCK_POLL_MS)
	}
	try {
		if (!sweptLocks.has(lockPath)) {
			sweptLocks.add(lockPath)
			await removeAbandonedPendingLocks(lockPath)
		}
		return await fn()
	} finally {
		await unlink(lockPath).catch(() => {})
	}
}

/**
 * Creates the lock already holding this process's pid, so a lock left by a process that died holding
 * it is taken at once. Creating the file first and writing the pid after left an empty lock whenever
 * the holder exited in between, and nobody could take that lock until it went stale.
 */
async function createLock(lockPath: string): Promise<boolean> {
	const pending = `${lockPath}.${process.pid}.${randomUUID()}${PENDING_SUFFIX}`
	await writeFile(pending, String(process.pid), { mode: 0o600 })
	try {
		await link(pending, lockPath)
		return true
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
		throw err
	} finally {
		await unlink(pending).catch(() => {})
	}
}

const PENDING_SUFFIX = '.tmp'
/** Locks whose directory this process has cleared of pending files that dead processes left. */
const sweptLocks = new Set<string>()

/** A process that exits while it takes a lock leaves its pending file; the next process to start removes it. */
async function removeAbandonedPendingLocks(lockPath: string): Promise<void> {
	const prefix = `${basename(lockPath)}.`
	for (const name of await readdir(dirname(lockPath)).catch(() => [])) {
		if (!name.startsWith(prefix) || !name.endsWith(PENDING_SUFFIX)) continue
		const pid = Number.parseInt(name.slice(prefix.length), 10)
		if (processGone(pid)) await unlink(join(dirname(lockPath), name)).catch(() => {})
	}
}

/** Whether the lock names a holder that no longer runs. A lock with no pid is held until it goes stale. */
async function holderGone(lockPath: string): Promise<boolean> {
	return processGone(Number.parseInt(await readFile(lockPath, 'utf8').catch(() => ''), 10))
}

function processGone(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false
	try {
		process.kill(pid, 0)
		return false
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === 'ESRCH'
	}
}

let logChain: Promise<void> = Promise.resolve()

/** Best-effort append-only logger. Never throws, never logs secrets. Rotates at 5 MB. */
export function logLine(path: string, line: string): void {
	logChain = logChain.then(async () => {
		try {
			const info = await stat(path).catch(() => null)
			if (info && info.size > 5 * 1024 * 1024) await rename(path, `${path}.1`).catch(() => {})
			await mkdir(dirname(path), { recursive: true, mode: 0o700 })
			await appendFile(path, line.endsWith('\n') ? line : `${line}\n`, { mode: 0o600 })
		} catch {
			// logging is best-effort only
		}
	})
}
