import type { OnlineHost } from '@openlayer/db/tables/online-hosts'
import { AGENT_CAPABILITY_PREFIX, ATTACHED_SESSIONS_ONLY } from '@openlayer/openlayer-api-contract/daemon/heartbeat'
import { getCodingAgentLabel } from '@openlayer/ui/components/coding-agent-badge'
import semver, { type SemVer } from 'semver'

export type DaemonVersionFields = Pick<OnlineHost, 'daemon_version' | 'distribution'>

/**
 * The daemon's version in the CLI series, or null when it cannot be placed there: desktop-bundled
 * daemons report the app release tag, and local builds report `dev`. A daemon that predates the
 * `distribution` field is read as CLI.
 */
export function parseCliDaemonVersion(host: DaemonVersionFields): SemVer | null {
	if (host.distribution === 'desktop') return null
	return semver.parse(host.daemon_version)
}

export function isAttachedSessionsOnly(host: Pick<OnlineHost, 'capabilities'>): boolean {
	return host.capabilities?.includes(ATTACHED_SESSIONS_ONLY) ?? false
}

export function mirroredAgentLabel(host: Pick<OnlineHost, 'capabilities'>): string | undefined {
	const agent = host.capabilities
		?.find((c) => c.startsWith(AGENT_CAPABILITY_PREFIX))
		?.slice(AGENT_CAPABILITY_PREFIX.length)
	return agent ? getCodingAgentLabel(agent) : undefined
}
