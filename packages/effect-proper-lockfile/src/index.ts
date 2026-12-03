export {
	LockAcquireError,
	LockAlreadyReleasedError,
	LockAlreadyHeldError,
	LockCheckError,
	LockCompromisedError,
	LockReleaseError,
} from './errors'
export { ProperLockfileLive } from './proper-lockfile.layer'
export { ProperLockfile, type LockLease, type LockOptions } from './proper-lockfile.service'
export { releaseLockSync, type OwnedLock } from './release-lock-sync'
