import { describe, expect, test } from 'vitest'

import { deriveSessionHostRepositoryReporting } from './useSessionHostRepositoryReporting'

const cliDaemon = (version: string) => ({
	host_name: 'mine',
	daemon_version: version,
	distribution: 'cli' as const,
	capabilities: [],
})

describe('deriveSessionHostRepositoryReporting', () => {
	test('given the viewer runs the host, a daemon below the floor cannot report', () => {
		expect(deriveSessionHostRepositoryReporting(cliDaemon('0.40.9'), undefined)).toEqual({
			state: 'cannot_report',
			hostName: 'mine',
		})
		expect(deriveSessionHostRepositoryReporting(cliDaemon('0.41.0'), undefined).state).toBe('reports')
	})

	test("given a teammate's host, the viewer gets the owner-only state with the host name", () => {
		expect(deriveSessionHostRepositoryReporting(undefined, { host_name: 'theirs' })).toEqual({
			state: 'owner_only',
			hostName: 'theirs',
		})
	})

	test('given no synced host row, the state is unknown', () => {
		expect(deriveSessionHostRepositoryReporting(undefined, undefined)).toEqual({ state: 'unknown', hostName: null })
	})
})
