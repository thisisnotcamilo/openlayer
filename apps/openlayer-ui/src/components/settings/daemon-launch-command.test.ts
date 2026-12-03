import { describe, expect, test } from 'vitest'

import { buildDaemonLaunchCommand, resolveDaemonLaunchBuildType } from './daemon-launch-command'

describe('resolveDaemonLaunchBuildType', () => {
	test('prefers the explicit remote daemon build type over the UI build type', () => {
		expect(resolveDaemonLaunchBuildType({ remoteDaemonBuildType: 'local', uiBuildType: 'prod' })).toBe('local')
	})

	test('falls back to the UI build type when the remote daemon build type is missing', () => {
		expect(resolveDaemonLaunchBuildType({ remoteDaemonBuildType: undefined, uiBuildType: 'prod' })).toBe('prod')
	})

	test('falls back to production when both build types are missing', () => {
		expect(resolveDaemonLaunchBuildType({ remoteDaemonBuildType: undefined, uiBuildType: undefined })).toBe('prod')
	})

	test('ignores unsupported build types', () => {
		expect(resolveDaemonLaunchBuildType({ remoteDaemonBuildType: 'beta', uiBuildType: 'local' })).toBe('local')
	})
})

describe('buildDaemonLaunchCommand', () => {
	// Every local user can read a process's arguments, so the token goes through the printf builtin into stdin
	test('keeps the launch token out of every command line', () => {
		const command = buildDaemonLaunchCommand({ remoteDaemonBuildType: 'prod', token: 'oll_secret' })
		expect(command.split(' | ')[1]).not.toContain('oll_secret')
		expect(command).not.toContain('--launch-token')
	})

	test('omits the environment flag for explicit production daemon launch tokens', () => {
		expect(buildDaemonLaunchCommand({ remoteDaemonBuildType: 'prod', token: 'tok_prod' })).toBe(
			"printf '%s\\n' tok_prod | OPENLAYER_LAUNCH_TOKEN_STDIN=1 openlayer daemon launch",
		)
	})

	test('omits the environment flag for production UI builds missing the remote daemon build type', () => {
		expect(
			buildDaemonLaunchCommand({ remoteDaemonBuildType: undefined, uiBuildType: 'prod', token: 'tok_prod' }),
		).toBe("printf '%s\\n' tok_prod | OPENLAYER_LAUNCH_TOKEN_STDIN=1 openlayer daemon launch")
	})

	test.each([
		[
			'local',
			"printf '%s\\n' tok | OPENLAYER_LAUNCH_TOKEN_STDIN=1 bun apps/cli/src/index.ts daemon launch --local",
		],
	] as const)('includes the expected flag for %s daemon launch tokens', (remoteDaemonBuildType, expected) => {
		expect(buildDaemonLaunchCommand({ remoteDaemonBuildType, token: 'tok' })).toBe(expected)
	})
})
