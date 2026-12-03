import { encodeDaemonProcessEvent } from '@openlayer/schemas/effect/daemon/process-event'

import { setShutdownExitCode } from '@/lib/shutdown-exit-code'
import { logger } from '@/logger'

/**
 * Exit status of a daemon whose credential the API or the sync proxy keeps rejecting (EX_NOPERM in
 * sysexits.h). The credential was revoked, went unused for 14 days, or its user is no longer an active
 * member, so a restart with the same credential cannot help. Supervisors should not restart on it.
 */
export const CREDENTIAL_REJECTED_EXIT_CODE = 77

/** A 401 on every answer, at least this many times and for this long, means the credential is dead; less is a blip. */
export const PERSISTENT_CREDENTIAL_REJECTION = { answers: 3, durationMs: 30_000 } as const

// One count per process: the API and the sync proxy check the daemon's one credential against the same ledger,
// and a starting daemon syncs through the proxy before it makes any API call.
const rejections = { count: 0, since: 0 }
// Set once, because gracefulShutdown's sendShutdown() call fails the same way and must not shut down again.
let shutdownRequested = false

function shutDown(input: { exitCode: number; message: string }): void {
	shutdownRequested = true
	console.error(encodeDaemonProcessEvent({ type: 'auth_failure', message: input.message }))
	setShutdownExitCode(input.exitCode)
	process.kill(process.pid, 'SIGTERM')
}

export function recordCredentialAccepted(): void {
	rejections.count = 0
}

export function recordCredentialRejected(): void {
	const now = Date.now()
	if (rejections.count === 0) rejections.since = now
	rejections.count += 1
	const persistent =
		rejections.count >= PERSISTENT_CREDENTIAL_REJECTION.answers &&
		now - rejections.since >= PERSISTENT_CREDENTIAL_REJECTION.durationMs
	if (!persistent || shutdownRequested) return
	const message = `The server rejected the daemon credential on ${rejections.count} requests over ${Math.round((now - rejections.since) / 1000)} seconds: it was revoked, the login that launched the daemon signed out, it went unused for 14 days, or its user is no longer an active member. Relaunch the daemon with a new launch token, or after \`openlayer login\`.`
	logger.fatal({ rejections: rejections.count, exitCode: CREDENTIAL_REJECTED_EXIT_CODE }, message)
	shutDown({ exitCode: CREDENTIAL_REJECTED_EXIT_CODE, message })
}

export function recordCredentialForbidden(error: unknown): void {
	if (shutdownRequested) return
	logger.fatal({ err: error, status: 403 }, 'Daemon auth failed on oRPC call. Triggering graceful shutdown.')
	shutDown({ exitCode: 1, message: 'Authentication failed (403). Please sign in again.' })
}
