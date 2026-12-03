import type { Logger } from '@openlayer/logger'
import { ElectricFetchError } from '@openlayer/schemas/effect/electric/fetch-error'
import * as Schema from 'effect/Schema'

/**
 * Duck-type check for FetchError from @electric-sql/client.
 *
 * We cannot use `instanceof FetchError` because Vite may pre-bundle a separate
 * copy of @electric-sql/client (inlined into @tanstack/electric-db-collection)
 * from the app's direct dependency. The error thrown by the bundled copy would
 * fail instanceof checks against the app's imported class.
 */
export function isFetchError(error: unknown): error is Error & ElectricFetchError {
	return error instanceof Error && Schema.is(ElectricFetchError)(error)
}

/**
 * True for expected auth-lifecycle churn — a request sent before sign-in resolves, or a 401/403 —
 * rather than a real sync bug, so query-mode sync does not log it as an error. The Electric handler
 * already skips
 * the same cases.
 *
 * Matches on stable, bundling-safe signals (never the class name, which fragments per release):
 * a FetchError `.status`, an `AccessTokenUnavailableError` `.name`, or an oRPC `code`.
 */
export function isAuthLifecycleError(error: unknown): boolean {
	if (isFetchError(error) && (error.status === 401 || error.status === 403)) return true
	if (error !== null && typeof error === 'object') {
		const { name, code, status } = error as { name?: unknown; code?: unknown; status?: unknown }
		if (name === 'AccessTokenUnavailableError') return true
		if (code === 'UNAUTHORIZED' || code === 'FORBIDDEN') return true
		if (status === 401 || status === 403) return true
	}
	return false
}

/**
 * Create an error handler for query-based sync collection errors.
 *
 * Used by query-based sync (via createSyncQueryFn onError) to log errors with
 * `sync.mode` and `sync.collection`.
 */
export function createQuerySyncErrorHandler(opts: {
	collectionName: string
	syncMode: 'electric' | 'query'
	logger?: Logger
}): (error: unknown) => void {
	const tags = {
		'sync.mode': opts.syncMode,
		'sync.collection': opts.collectionName,
	}

	return (error: unknown) => {
		// Auth-lifecycle churn (sign-in not resolved yet, 401 or 403) is expected, mirroring the
		// Electric handler.
		if (isAuthLifecycleError(error)) return
		opts.logger?.error(`Error syncing ${opts.collectionName} via query:`, error, tags)
	}
}

const AUTH_ERROR_RETRY_DELAY_MS = 2_000

/**
 * Create an error handler for Electric sync collection errors.
 *
 * Consolidates the common Electric onError logic across all apps:
 * - 409 → return `{}` (Electric control flow, re-sync immediately)
 * - 401/403 → delay 2s + return `{}` (retry; the next request carries the current credential);
 *   401 also calls onCredentialRejected
 * - 404 → log → return `undefined` (stop sync)
 * - Unknown → log → return `{}` if shouldRetryOnFailure, else stop
 *
 * The 401/403 retry works because every request goes through the collection's fetch client,
 * which sends the credential current at that moment. After a brief auth blip the next request
 * gets valid auth. Returning `undefined` instead would permanently tear down the shape stream
 * (recoverable only by a full reload), which is the CORE-1326 "left nav hangs / stale data"
 * failure.
 *
 * @param opts.collectionName - Name used in log messages
 * @param opts.shouldRetryOnFailure - Whether to signal Electric to re-init on unknown errors
 * @param opts.logger - Logger instance from @openlayer/logger
 * @param opts.onCredentialRejected - Called on each 401, the sync proxy's answer to a credential it
 *   does not accept, so a caller with a fixed credential can tell a dead one from a blip. A 403 is
 *   not reported: the proxy accepted the credential and refused only that shape.
 * @param opts.authErrorRetryDelayMs - Override for tests; production defaults to 2 seconds
 */
export function createElectricSyncErrorHandler(opts: {
	collectionName: string
	shouldRetryOnFailure: boolean
	logger: Logger
	onCredentialRejected?: () => void
	authErrorRetryDelayMs?: number
}): (error: unknown) => Promise<{} | undefined> | {} | undefined {
	return async (error: unknown): Promise<{} | undefined> => {
		// Electric's FetchError carries the shape URL on `.url` even when the message
		// is a bare network string like "Load failed" / "Failed to fetch".
		const url = isFetchError(error) ? error.url : undefined

		if (isFetchError(error)) {
			if (error.status === 401 || error.status === 403) {
				if (error.status === 401) opts.onCredentialRejected?.()
				opts.logger.info(`Auth error (${error.status}) syncing ${opts.collectionName}; retrying after delay`)
				await new Promise((resolve) =>
					setTimeout(resolve, opts.authErrorRetryDelayMs ?? AUTH_ERROR_RETRY_DELAY_MS),
				)
				return {}
			}
			if (error.status === 404) {
				opts.logger.error(`Sync endpoint not found for ${opts.collectionName} (url: ${url}); stopping sync.`)
				return
			}
			if (error.status === 409) {
				return {}
			}
		}

		opts.logger.error(`Error syncing ${opts.collectionName} (url: ${url ?? 'unknown'}):`, error)
		if (opts.shouldRetryOnFailure) {
			return {}
		}
	}
}
