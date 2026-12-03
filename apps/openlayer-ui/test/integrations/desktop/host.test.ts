import { afterEach, describe, expect, it, vi } from 'vitest'

const { getTauriHostId } = vi.hoisted(() => ({ getTauriHostId: vi.fn() }))

vi.mock('@/integrations/tauri/daemon', () => ({ getHostId: getTauriHostId }))

import { getHostId } from '@/integrations/desktop/host'

describe('desktop host dispatch', () => {
	afterEach(() => {
		delete (window as Window & { __TAURI__?: unknown }).__TAURI__
		vi.clearAllMocks()
	})

	it('uses Tauri and preserves browser fallback', async () => {
		;(window as Window & { __TAURI__?: unknown }).__TAURI__ = {}
		getTauriHostId.mockResolvedValue('tauri-host')
		await expect(getHostId()).resolves.toBe('tauri-host')

		delete (window as Window & { __TAURI__?: unknown }).__TAURI__
		await expect(getHostId()).resolves.toBeNull()
	})
})
