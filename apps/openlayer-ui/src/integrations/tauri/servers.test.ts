import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const acme = { id: 'd6d3bc0a255cff1b', baseUrl: 'https://acme.test', label: 'Acme' }
const origins = { apiOrigin: 'a', syncOrigin: 's', appOrigin: 'p' }
const realSessionStorage = window.sessionStorage

// Each test document loads a fresh module, as each window load does, and keeps the tab's sessionStorage.
const loadDocument = async () => {
	vi.resetModules()
	return import('./servers')
}

beforeEach(() => {
	realSessionStorage.clear()
	invoke.mockReset()
	vi.stubGlobal('location', { assign: vi.fn() })
})

afterEach(() => {
	vi.unstubAllGlobals()
	Object.defineProperty(window, 'sessionStorage', { configurable: true, value: realSessionStorage })
})

describe('documentNeedsReload', () => {
	it('reloads the first document once and keeps the next one', async () => {
		// Given a new tab whose servers_active just connected Acme
		// When the first document asks, and then the document that reload loads asks
		const first = (await loadDocument()).documentNeedsReload(acme.id)
		const second = (await loadDocument()).documentNeedsReload(acme.id)
		// Then only the first reloads
		expect([first, second]).toEqual([true, false])
	})

	it('reloads again after a document saw no connected server', async () => {
		// Given a document that loaded for Acme, then one whose servers_active failed
		;(await loadDocument()).documentNeedsReload(acme.id)
		;(await loadDocument()).documentNeedsReload(acme.id)
		;(await loadDocument()).documentNeedsReload(null)
		// When Acme connects again in the next document
		// Then that document reloads, since it loaded while no server was connected
		expect((await loadDocument()).documentNeedsReload(acme.id)).toBe(true)
	})

	it('never reloads when the tab cannot keep the marker', async () => {
		// Given a tab whose sessionStorage refuses writes
		const refusing = {
			getItem: () => null,
			removeItem: () => {},
			setItem: () => {
				throw new DOMException('quota', 'QuotaExceededError')
			},
		}
		Object.defineProperty(window, 'sessionStorage', { configurable: true, value: refusing })
		// When every document asks
		const { documentNeedsReload } = await loadDocument()
		// Then none reloads, so the boot cannot loop
		expect([documentNeedsReload(acme.id), documentNeedsReload(acme.id)]).toEqual([false, false])
	})
})

describe('switchToServer', () => {
	it('connects the server from this page and refuses server commands until the next document', async () => {
		// Given servers_active answers only after a background session read was attempted
		const { invokeForConnectedServer, switchToServer } = await loadDocument()
		let backgroundRead: Promise<unknown> | undefined
		invoke.mockImplementation(async (command: string) => {
			if (command === 'servers_active') {
				backgroundRead = invokeForConnectedServer('session_keychain_read')
				return { profile: acme, connection: { kind: 'connected', origins } }
			}
			return null
		})
		// When the window switches to Acme
		await switchToServer(acme.id)
		// Then the background read never reached the native side, and only the registry commands ran
		await expect(backgroundRead).rejects.toThrow('session_keychain_read was not sent')
		expect(invoke.mock.calls.map(([command]) => command)).toEqual(['servers_activate', 'servers_active'])
		expect(window.location.assign).toHaveBeenCalledWith('/')
		// And the document it navigates to is already the one loaded for Acme
		expect((await loadDocument()).documentNeedsReload(acme.id)).toBe(false)
	})

	it('keeps server commands working when the server could not be activated', async () => {
		// Given servers_activate refuses an unknown id
		const { invokeForConnectedServer, switchToServer } = await loadDocument()
		invoke.mockImplementation(async (command: string) => {
			if (command === 'servers_activate') throw { kind: 'unknownServer', id: 'gone' }
			return null
		})
		// When the switch fails
		await expect(switchToServer('gone')).rejects.toEqual({ kind: 'unknownServer', id: 'gone' })
		// Then this window stays on its server and can still read its session
		await expect(invokeForConnectedServer('session_keychain_read')).resolves.toBeNull()
		expect(window.location.assign).not.toHaveBeenCalled()
	})
})
