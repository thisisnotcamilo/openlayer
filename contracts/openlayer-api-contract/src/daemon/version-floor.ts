import type { OnlineHost } from '@openlayer/db/tables/online-hosts'

import { ATTACHED_SESSIONS_ONLY } from './heartbeat'

/** The first CLI daemon release with organization-free credentials and store keys: older daemons address keys this API no longer serves. */
const FLOOR_RELEASE = [0, 41, 0] as const

/** The oldest CLI daemon the API serves. */
export const DAEMON_CLI_VERSION_FLOOR = FLOOR_RELEASE.join('.')

export type DaemonVersionFloorFields = Pick<OnlineHost, 'daemon_version' | 'distribution' | 'capabilities'>

/** A prerelease or build suffix is ignored, so `0.40.9-rc.1` is as far below the floor as `0.40.9`. */
const CLI_VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$/

/**
 * Whether the host's last heartbeat came from an openlayer-daemon older than the floor. Only a
 * version that places the daemon on the CLI series can put it below: a mirror host (the Claude Code
 * plugin) is not openlayer-daemon, a desktop daemon reports the app release tag and updates with the
 * app, and a build from source reports `dev`. A null version is a daemon that predates the version
 * field, which is older than the floor.
 */
export function isBelowDaemonVersionFloor(host: DaemonVersionFloorFields): boolean {
	if (host.capabilities?.includes(ATTACHED_SESSIONS_ONLY)) return false
	if (host.distribution === 'desktop') return false
	if (host.daemon_version === null) return true
	const match = CLI_VERSION.exec(host.daemon_version)
	if (match === null) return false
	const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])]
	const [floorMajor, floorMinor, floorPatch] = FLOOR_RELEASE
	if (major !== floorMajor) return major < floorMajor
	if (minor !== floorMinor) return minor < floorMinor
	return patch < floorPatch
}
