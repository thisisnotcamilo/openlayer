import type { AgentProbeResult } from '@openlayer/openlayer-electron-rpc'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { tauri } = vi.hoisted(() => ({
	tauri: {
		checkClaudeInstalled: vi.fn(),
		probeCodingAgent: vi.fn(),
	},
}))

vi.mock('@/integrations/tauri/claude-diagnostics', () => tauri)

import { checkClaudeInstalled, probeCodingAgent } from '@/integrations/desktop/diagnostics'

const diagnostic = {
	path: '/Users/test/.local/bin/claude',
	version: '2.1.177',
	installation_source: 'native',
	is_recommended: true,
	is_version_supported: true,
}

const probeResult: AgentProbeResult = {
	status: 'ready',
	agent: 'claude',
	path: '/Users/test/.local/bin/claude',
	version: '2.1.177',
	installationSource: 'native',
	checkedAt: 42,
}

describe('desktop diagnostics dispatch', () => {
	afterEach(() => {
		delete (window as Window & { __TAURI__?: unknown }).__TAURI__
		vi.clearAllMocks()
	})

	it('routes every operation through Tauri', async () => {
		;(window as Window & { __TAURI__?: unknown }).__TAURI__ = {}
		tauri.checkClaudeInstalled.mockResolvedValue(diagnostic)
		tauri.probeCodingAgent.mockResolvedValue(probeResult)

		await expect(checkClaudeInstalled()).resolves.toEqual(diagnostic)
		await expect(probeCodingAgent({ agent: 'claude', preferredPath: diagnostic.path })).resolves.toEqual(
			probeResult,
		)

		expect(tauri.probeCodingAgent).toHaveBeenCalledWith({ agent: 'claude', preferredPath: diagnostic.path })
	})

	it('uses safe browser fallbacks', async () => {
		await expect(checkClaudeInstalled()).rejects.toThrow('require the native app')
		await expect(probeCodingAgent({ agent: 'claude', preferredPath: null })).rejects.toThrow(
			'Coding-agent probes are not available in this host',
		)
		expect(tauri.checkClaudeInstalled).not.toHaveBeenCalled()
		expect(tauri.probeCodingAgent).not.toHaveBeenCalled()
	})
})
