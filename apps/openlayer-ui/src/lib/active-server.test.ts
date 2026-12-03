import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const origins = (host: string) => ({
	apiOrigin: `https://${host}:8445`,
	syncOrigin: `https://${host}:8446`,
	appOrigin: `https://${host}`,
})
const acme = {
	profile: { id: 'd6d3bc0a255cff1b', baseUrl: 'https://acme.test', label: 'Acme' },
	origins: origins('acme.test'),
}
const globex = {
	profile: { id: '0123456789abcdef', baseUrl: 'https://globex.test', label: 'Globex' },
	origins: origins('globex.test'),
}

const realLocalStorage = window.localStorage
const realSessionStorage = window.sessionStorage

// Each test loads a fresh module, as each window load does.
const loadActiveServer = async () => {
	vi.resetModules()
	return import('./active-server')
}

beforeEach(() => {
	realLocalStorage.clear()
	realSessionStorage.clear()
})

afterEach(() => {
	vi.unstubAllEnvs()
	Object.defineProperty(window, 'localStorage', { configurable: true, value: realLocalStorage })
	Object.defineProperty(window, 'sessionStorage', { configurable: true, value: realSessionStorage })
})

describe('activeServer', () => {
	it('returns the build env origins in the browser build', async () => {
		// Given a browser build with VITE_PUBLIC_* origins and no desktop server
		vi.stubEnv('VITE_PUBLIC_OPENLAYER_API_ORIGIN', 'https://api.example.com')
		vi.stubEnv('VITE_PUBLIC_SYNC_ORIGIN', '')
		vi.stubEnv('VITE_PUBLIC_APP_ORIGIN', 'https://app.example.com')
		const { activeServer, serverScopedKey } = await loadActiveServer()

		// Then the origins are the env values, an empty one reads as absent, and keys keep their names
		expect(activeServer()).toEqual({
			profile: null,
			apiOrigin: 'https://api.example.com',
			syncOrigin: undefined,
			appOrigin: 'https://app.example.com',
		})
		expect(serverScopedKey('openlayer-drafts')).toBe('openlayer-drafts')
	})

	it('returns the connected server origins in the desktop app', async () => {
		const { activeServer, setActiveServer } = await loadActiveServer()
		setActiveServer(globex)
		expect(activeServer()).toEqual({ profile: globex.profile, ...globex.origins })
	})
})

describe('server scoped storage', () => {
	it('gives two servers disjoint keys', async () => {
		const { serverScopedKey, setActiveServer } = await loadActiveServer()
		setActiveServer(acme)
		const acmeKey = serverScopedKey('openlayer-drafts')
		setActiveServer(globex)
		expect(serverScopedKey('openlayer-drafts')).not.toBe(acmeKey)
	})

	it('keeps each server to its own localStorage and sessionStorage values', async () => {
		// Given Acme wrote a draft, a session value, and the theme
		let module = await loadActiveServer()
		module.setActiveServer(acme)
		module.scopeStorageToActiveServer()
		localStorage.setItem('openlayer-drafts', 'acme draft')
		sessionStorage.setItem('comment:reply:root', 'acme reply')
		localStorage.setItem('openlayer-theme', '"catppuccin"')

		// When the window reloads into Globex
		Object.defineProperty(window, 'localStorage', { configurable: true, value: realLocalStorage })
		Object.defineProperty(window, 'sessionStorage', { configurable: true, value: realSessionStorage })
		module = await loadActiveServer()
		module.setActiveServer(globex)
		module.scopeStorageToActiveServer()

		// Then Globex sees none of Acme's values except the device-wide theme, and its writes stay its own
		expect(localStorage.getItem('openlayer-drafts')).toBeNull()
		expect(sessionStorage.getItem('comment:reply:root')).toBeNull()
		expect(localStorage.getItem('openlayer-theme')).toBe('"catppuccin"')
		localStorage.setItem('openlayer-drafts', 'globex draft')
		expect(localStorage.length).toBe(1)
		expect(localStorage.key(0)).toBe('openlayer-drafts')
		localStorage.clear()
		expect(realLocalStorage.getItem(`${acme.profile.id}:openlayer-drafts`)).toBe('acme draft')
		expect(realSessionStorage.getItem(`${acme.profile.id}:comment:reply:root`)).toBe('acme reply')
		expect(realLocalStorage.getItem(`${globex.profile.id}:openlayer-drafts`)).toBeNull()
	})
})
