import { logger } from '@/logger'

export const ORPHAN_CHECK_INTERVAL_MS = 1000

// The desktop app names itself in OPENLAYER_DAEMON_PARENT_PID: a parent killed before the daemon
// reads its own ppid leaves no trace of who launched it.
export function parentPidFrom(declared: string | undefined): number | null {
	if (declared === undefined) return null
	const pid = Number(declared)
	if (!Number.isSafeInteger(pid) || pid <= 1) {
		throw new Error(`OPENLAYER_DAEMON_PARENT_PID is "${declared}"; expected the launching app's pid`)
	}
	return pid
}

export function startOrphanDetection(onOrphaned: () => void, parentPid: number | null): () => void {
	if (parentPid === null) {
		logger.info('Orphan detection disabled')
		return () => {}
	}

	if (process.ppid !== parentPid) {
		logger.warn({ parentPid, currentPpid: process.ppid }, 'Parent process died before orphan detection started')
		onOrphaned()
		return () => {}
	}

	let orphaned = false
	const interval = setInterval(() => {
		if (orphaned || process.ppid === parentPid) {
			return
		}

		orphaned = true
		logger.warn({ parentPid, currentPpid: process.ppid }, 'Parent process died, daemon is orphaned')
		onOrphaned()
	}, ORPHAN_CHECK_INTERVAL_MS)

	logger.info({ parentPid, intervalMs: ORPHAN_CHECK_INTERVAL_MS }, 'Orphan detection started')

	return () => {
		clearInterval(interval)
		logger.info('Orphan detection stopped')
	}
}
