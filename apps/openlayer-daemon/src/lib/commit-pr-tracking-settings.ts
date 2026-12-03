/**
 * Both collectors gate on this cache alone, and it defaults OFF until seeded. The commit watcher
 * re-reads it on every reconcile, so an org opt-in or a member exclusion reaches a running daemon
 * within one reconcile interval.
 */
type CommitAndPrTrackingFlags = {
	commitTrackingEnabled: boolean
	prTrackingEnabled: boolean
}

function createCommitAndPrTrackingCache() {
	let flags: CommitAndPrTrackingFlags = { commitTrackingEnabled: false, prTrackingEnabled: false }

	return {
		set(next: CommitAndPrTrackingFlags): void {
			flags = { commitTrackingEnabled: next.commitTrackingEnabled, prTrackingEnabled: next.prTrackingEnabled }
		},
		commitTrackingEnabled: (): boolean => flags.commitTrackingEnabled,
		prTrackingEnabled: (): boolean => flags.prTrackingEnabled,
	}
}

export const commitAndPrTrackingCache = createCommitAndPrTrackingCache()
