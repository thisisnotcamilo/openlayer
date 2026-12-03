import { afterEach, describe, expect, it, vi } from 'vitest'

const { tauriRead, tauriWrite } = vi.hoisted(() => ({
	tauriRead: vi.fn(),
	tauriWrite: vi.fn(),
}))

vi.mock('@/integrations/tauri/workspace-config', () => ({
	readWorkspaceConfig: tauriRead,
	writeWorkspaceConfig: tauriWrite,
	ensureWorkspaceLocalGitignore: vi.fn(),
	openWorkspaceConfigInEditor: vi.fn(),
}))

import { readWorkspaceConfig, writeWorkspaceConfig } from '@/integrations/desktop/workspace-config'

describe('desktop workspace config dispatch', () => {
	afterEach(() => {
		delete (window as Window & { __TAURI__?: unknown }).__TAURI__
		vi.clearAllMocks()
	})

	it('dispatches reads and writes to Tauri', async () => {
		;(window as Window & { __TAURI__?: unknown }).__TAURI__ = {}
		tauriRead.mockResolvedValue({ content: '{}', exists: true })
		tauriWrite.mockResolvedValue(undefined)

		await expect(readWorkspaceConfig('/repo', 'repo')).resolves.toEqual({ content: '{}', exists: true })
		await writeWorkspaceConfig({ directory: '/repo', target: 'repo', content: '{}' })
		expect(tauriWrite).toHaveBeenCalledWith({ directory: '/repo', target: 'repo', content: '{}' })
	})

	it('dispatches to Tauri and degrades in a browser', async () => {
		;(window as Window & { __TAURI__?: unknown }).__TAURI__ = {}
		tauriRead.mockResolvedValue({ content: null, exists: false })
		await expect(readWorkspaceConfig('/repo', 'local')).resolves.toEqual({ content: null, exists: false })

		delete (window as Window & { __TAURI__?: unknown }).__TAURI__
		await expect(readWorkspaceConfig('/repo', 'repo')).resolves.toEqual({ content: null, exists: false })
	})
})
