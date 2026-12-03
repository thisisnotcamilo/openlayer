import { describe, expect, test } from 'vitest'

import { isBelowDaemonVersionFloor } from '../src/daemon/version-floor'

const cliHost = (daemon_version: string | null) => ({
	daemon_version,
	distribution: 'cli' as const,
	capabilities: ['reportsRepositories', 'providerLogin', 'restartsAfterSelfUpdate'],
})

describe('daemon version floor', () => {
	test.each(['0.41.0', '0.41.7', '0.42.0', '0.41.29', '1.0.0', 'v0.41.0'])(
		'Given a CLI daemon at %s, then it meets the floor',
		(version) => {
			expect(isBelowDaemonVersionFloor(cliHost(version))).toBe(false)
		},
	)

	test.each(['0.40.29', '0.40.0', '0.31.215', '0.30.999', '0.0.1'])(
		'Given a CLI daemon at %s, then it is below the floor',
		(version) => {
			expect(isBelowDaemonVersionFloor(cliHost(version))).toBe(true)
		},
	)

	test('Given a daemon that predates the version field, then it is below the floor', () => {
		expect(isBelowDaemonVersionFloor({ daemon_version: null, distribution: null, capabilities: null })).toBe(true)
	})

	test('Given a daemon that predates the distribution field, then its version alone decides', () => {
		expect(isBelowDaemonVersionFloor({ daemon_version: '0.31.183', distribution: null, capabilities: null })).toBe(
			true,
		)
		expect(isBelowDaemonVersionFloor({ daemon_version: '0.41.0', distribution: null, capabilities: null })).toBe(
			false,
		)
	})

	test.each(['0.41.0-beta.0', '0.42.0-rc1', '0.41.29+build.7'])(
		'Given a CLI daemon at suffixed %s at or above the floor, then it meets the floor',
		(version) => {
			expect(isBelowDaemonVersionFloor(cliHost(version))).toBe(false)
		},
	)

	test.each(['0.20.0-beta.0', '0.1.0-rc1', '0.40.29-dev.3', 'v0.40.0+abc'])(
		'Given a CLI daemon at suffixed %s below the floor, then it is below the floor',
		(version) => {
			expect(isBelowDaemonVersionFloor(cliHost(version))).toBe(true)
		},
	)

	test.each(['dev', 'unknown', '0.31', 'release-0.20.0'])(
		'Given a CLI daemon reporting non-version %s, then it meets the floor',
		(version) => {
			expect(isBelowDaemonVersionFloor(cliHost(version))).toBe(false)
		},
	)

	test('Given a desktop daemon reporting an app release tag lower than the floor, then it meets the floor', () => {
		expect(
			isBelowDaemonVersionFloor({ daemon_version: '0.1.0', distribution: 'desktop', capabilities: null }),
		).toBe(false)
	})

	test('Given a mirror host that sends no version, then it meets the floor', () => {
		expect(
			isBelowDaemonVersionFloor({
				daemon_version: null,
				distribution: null,
				capabilities: ['attachedSessionsOnly', 'agent:claude-code'],
			}),
		).toBe(false)
	})
})
