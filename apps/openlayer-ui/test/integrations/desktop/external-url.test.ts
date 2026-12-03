import { afterEach, describe, expect, it, vi } from 'vitest'

const { openTauri } = vi.hoisted(() => ({ openTauri: vi.fn() }))

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: openTauri }))

import { openExternalUrl } from '@/integrations/desktop/external-url'

describe('desktop external URL dispatch', () => {
	afterEach(() => {
		delete (window as Window & { __TAURI__?: unknown }).__TAURI__
		vi.restoreAllMocks()
	})

	it('preserves direct Tauri and browser behavior', async () => {
		;(window as Window & { __TAURI__?: unknown }).__TAURI__ = {}
		openTauri.mockResolvedValue(undefined)
		await openExternalUrl('https://tauri.example')
		expect(openTauri).toHaveBeenCalledWith('https://tauri.example')

		delete (window as Window & { __TAURI__?: unknown }).__TAURI__
		const windowOpen = vi.spyOn(window, 'open').mockReturnValue(null)
		await openExternalUrl('https://browser.example')
		expect(windowOpen).toHaveBeenCalledWith('https://browser.example', '_blank', 'noopener,noreferrer')
	})

	it('preserves Promise-facing Tauri failures', async () => {
		;(window as Window & { __TAURI__?: unknown }).__TAURI__ = {}
		openTauri.mockRejectedValue({ _tag: 'ExternalUrlOpenError', message: 'failed' })
		await expect(openExternalUrl('https://example.com')).rejects.toMatchObject({ _tag: 'ExternalUrlOpenError' })
	})
})
