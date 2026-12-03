import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

const stateDirectories: string[] = []

afterEach(async () => {
	vi.unstubAllEnvs()
	vi.resetModules()
	await Promise.all(stateDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

async function serverStateDirectory(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), 'openlayer-server-state-'))
	stateDirectories.push(directory)
	vi.stubEnv('OPENLAYER_STATE_DIR', directory)
	vi.stubEnv('LOG_BASE', undefined)
	vi.stubEnv('DEVSTACK_ID', undefined)
	vi.stubEnv('OPENLAYER_RPI_PLUGIN_PATH', undefined)
	vi.stubEnv('OPENLAYER_PLUGIN_PATH', undefined)
	vi.stubEnv('OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN', undefined)
	vi.resetModules()
	return directory
}

describe('a daemon the desktop app starts for one server', () => {
	test('keeps every path in that server state directory', async () => {
		// Given the desktop app started the daemon with its server's state directory
		const stateDir = await serverStateDirectory()

		// When the daemon resolves each place it writes
		const { getArtifactStoragePath } = await import('@/lib/artifact-paths')
		const { isArtifactPath } = await import('@/agents/claudecode/whitelist')
		const { ensureOpenlayerPluginOnDisk, ensureRpiPluginOnDisk } = await import('@/plugins/ensure-plugin')
		const logPaths = await import('@/lib/log-paths')

		// Then each one is inside the state directory
		expect(getArtifactStoragePath('task-1')).toBe(join(stateDir, 'artifacts', 'task-1'))
		expect(isArtifactPath(join(stateDir, 'artifacts', 'task-1', 'plan.md'), '/repo')).toBe(true)
		const rpiPluginPath = await ensureRpiPluginOnDisk()
		expect(dirname(rpiPluginPath)).toBe(join(stateDir, 'plugins', 'openlayer-rpi'))
		expect(basename(rpiPluginPath)).toMatch(/^[0-9a-f]{16}$/)
		const openlayerPluginPath = await ensureOpenlayerPluginOnDisk()
		expect(dirname(openlayerPluginPath)).toBe(join(stateDir, 'plugins', 'openlayer'))
		expect(basename(openlayerPluginPath)).toMatch(/^[0-9a-f]{16}$/)
		for (const logPath of [
			logPaths.daemonLogFilePath,
			logPaths.daemonErrorLogFilePath,
			logPaths.daemonEffectLogFilePath,
			logPaths.workspaceSetupLogDirectory,
			logPaths.codexDiagnosticsLogFilePath,
		]) {
			expect(logPath.startsWith(join(stateDir, 'logs'))).toBe(true)
		}
	})

	test('does not treat another server artifact storage as its own', async () => {
		// Given two servers' state directories
		const otherServer = await serverStateDirectory()
		await serverStateDirectory()

		// When an agent writes into the other server's artifact storage
		const { isArtifactPath } = await import('@/agents/claudecode/whitelist')

		// Then the write is not auto-approved as an artifact write
		expect(isArtifactPath(join(otherServer, 'artifacts', 'task-1', 'plan.md'), '/repo')).toBe(false)
	})
})
