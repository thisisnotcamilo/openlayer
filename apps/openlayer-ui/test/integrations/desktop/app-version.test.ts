import { afterEach, describe, expect, it, vi } from 'vitest'

const { getTauriVersion } = vi.hoisted(() => ({ getTauriVersion: vi.fn() }))

vi.mock('@tauri-apps/api/app', () => ({ getVersion: getTauriVersion }))

import { getAppVersion } from '@/integrations/desktop/app-version'

describe('desktop app version dispatch', () => {
	afterEach(() => {
		delete (window as Window & { __TAURI__?: unknown }).__TAURI__
		vi.clearAllMocks()
	})

	it('uses the direct Tauri API', async () => {
		;(window as Window & { __TAURI__?: unknown }).__TAURI__ = {}
		getTauriVersion.mockResolvedValue('2.3.4')

		await expect(getAppVersion()).resolves.toBe('2.3.4')
		expect(getTauriVersion).toHaveBeenCalledOnce()
	})

	it('returns null in the browser', async () => {
		await expect(getAppVersion()).resolves.toBeNull()
		expect(getTauriVersion).not.toHaveBeenCalled()
	})
})
