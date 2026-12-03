import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
	tauri: vi.fn<() => boolean>(),
	setTauriAppearance: vi.fn(),
}))

vi.mock('@/lib/utils', () => ({ isTauri: mocks.tauri }))
vi.mock('@/integrations/tauri/theme', () => ({ setWindowAppearance: mocks.setTauriAppearance }))

import { setWindowAppearance, setWindowTheme } from './theme'

describe('desktop window theme facade', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.tauri.mockReturnValue(false)
	})

	it('dispatches the mapped appearance to Tauri', async () => {
		mocks.tauri.mockReturnValue(true)

		await setWindowTheme('solarized-light')

		expect(mocks.setTauriAppearance).toHaveBeenCalledWith('light')
	})

	it('dispatches the system appearance to Tauri', async () => {
		mocks.tauri.mockReturnValue(true)
		await setWindowAppearance('system')
		expect(mocks.setTauriAppearance).toHaveBeenCalledWith('system')
	})

	it('is a browser no-op', async () => {
		await setWindowTheme('catppuccin')
		expect(mocks.setTauriAppearance).not.toHaveBeenCalled()
	})
})
