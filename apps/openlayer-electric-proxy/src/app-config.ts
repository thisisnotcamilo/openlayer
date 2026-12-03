import type { AppRuntime } from './lib/effect/runtime'
import type { DbClient } from './lib/queries'

export type SimpleAuthContext = { userId: string; hostId?: string }

/**
 * A long-lived read authorized by task or session access sets this to the same check, so the auth
 * middleware repeats it on its re-authentication tick and ends the stream once access is gone.
 */
export type AccessRecheck = () => Promise<boolean>

export type AppConfig = {
	/** Electric SQL shape URL (required) */
	electricShapeUrl: string
	/** Electric secret for authenticated requests (optional in dev) */
	electricSecret?: string
	/** Durable Streams base URL (legacy input name); may include a path prefix. */
	durableStreamsOrigin: string
	/** Test auth context - if provided, bypasses real auth (for testing only) */
	testAuthContext?: SimpleAuthContext
	/** Application Effect runtime for auth, metrics, and proxy paths */
	effectRuntime: AppRuntime
	/** Database client for routes that need DB access; it also backs the identity credential ledger */
	db: DbClient
	/** Browser origins whose requests may carry the session cookie; none when unset */
	allowedOrigins?: ReadonlySet<string>
	/** How long a response delivers on one authentication before it authenticates again; REAUTHENTICATION_INTERVAL_MS when unset */
	reauthenticationIntervalMs?: number
}
