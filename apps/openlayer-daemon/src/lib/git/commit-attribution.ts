import { armSessionAttribution, recordAgentActivity } from '@openlayer/git-attribution'
import type { CodingAgent } from '@openlayer/schemas/coding-agent'

import { commitAndPrTrackingCache } from '@/lib/commit-pr-tracking-settings'
import { APP_ORIGIN } from '@/lib/macros'
import { normalizePath } from '@/lib/utils'
import { logger } from '@/logger'

/**
 * GitHub squash merges re-derive co-authors from commit AUTHORS and do not promote trailers, which is
 * why the ledger records branch commits BEFORE they are squashed.
 */

export function isCommitAttributionEnabled(): boolean {
	return commitAndPrTrackingCache.commitTrackingEnabled()
}

/**
 * The env is returned even when arming declines (unwritable state dir): the session id in the env
 * keeps the inferred-tier correlation intact.
 */
export async function commitAttributionEnv(
	sessionId: string,
	opts: { cwd: string; codingAgent?: CodingAgent },
): Promise<Record<string, string>> {
	if (!isCommitAttributionEnabled()) return {}
	const { env } = await armSessionAttribution({
		cwd: opts.cwd,
		sessionId,
		codingAgent: opts.codingAgent ?? 'claude',
		appOrigin: resolveAppOrigin(),
	})
	return env
}

/**
 * A missing origin degrades to a relative `/sessions/<id>` trailer, which capture still parses, so
 * the commit keeps its `confirmed` tier and only the clickable link is lost.
 */
let missingAppOriginReported = false
function resolveAppOrigin(): string {
	if (APP_ORIGIN) return APP_ORIGIN
	if (!missingAppOriginReported) {
		missingAppOriginReported = true
		const error = new Error('OPENLAYER_APP_ORIGIN is not set')
		logger.error({ err: error }, 'APP_ORIGIN not set, commit trailers will carry a relative session link')
	}
	return ''
}

/**
 * The gate is re-checked per call because it can flip mid-session, and the write is not awaited so
 * attribution never stalls event processing.
 */
export function recordAttributedAgentActivity(input: {
	workingDirectory: string
	sessionId: string
	toolName: string
	toolInput: unknown
}): void {
	if (!isCommitAttributionEnabled()) return
	void recordAgentActivity({
		cwd: normalizePath(input.workingDirectory),
		sessionId: input.sessionId,
		toolName: input.toolName,
		toolInput: input.toolInput,
	})
}
