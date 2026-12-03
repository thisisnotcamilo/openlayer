import type { ServerOrigins, ServerProfile } from '@/integrations/tauri/servers'
import { isTauri } from '@/lib/utils'

export interface ActiveServer {
	profile: ServerProfile | null
	apiOrigin: string
	syncOrigin: string | undefined
	appOrigin: string | undefined
}

// index.html applies the theme before any script module runs, so the theme stays one per device.
const DEVICE_WIDE_KEYS = new Set(['openlayer-theme'])

let connected: { profile: ServerProfile; origins: ServerOrigins } | null = null

export function setActiveServer(server: { profile: ServerProfile; origins: ServerOrigins }): void {
	connected = server
}

/**
 * The origins this window talks to. The desktop app reads them from the active server at runtime;
 * the browser build keeps reading its `VITE_PUBLIC_*` values, read on every call so tests can stub them.
 */
export function activeServer(): ActiveServer {
	if (connected) return { profile: connected.profile, ...connected.origins }
	// Reading before main.tsx connected would hand out build-time origins for a server nobody chose.
	if (isTauri()) throw new Error('activeServer() was read before main.tsx connected a server')
	return {
		profile: null,
		apiOrigin: import.meta.env.VITE_PUBLIC_OPENLAYER_API_ORIGIN || 'http://localhost:8700',
		syncOrigin: import.meta.env.VITE_PUBLIC_SYNC_ORIGIN || undefined,
		appOrigin: import.meta.env.VITE_PUBLIC_APP_ORIGIN || undefined,
	}
}

export function serverScopedKey(name: string): string {
	return connected && !DEVICE_WIDE_KEYS.has(name) ? `${connected.profile.id}:${name}` : name
}

class ServerScopedStorage implements Storage {
	[name: string]: unknown

	constructor(private readonly storage: Storage) {}

	private names(): string[] {
		const prefix = serverScopedKey('')
		const names: string[] = []
		for (let index = 0; index < this.storage.length; index++) {
			const key = this.storage.key(index)
			if (key?.startsWith(prefix)) names.push(key.slice(prefix.length))
		}
		return names
	}

	get length(): number {
		return this.names().length
	}

	key(index: number): string | null {
		return this.names()[index] ?? null
	}

	getItem(name: string): string | null {
		return this.storage.getItem(serverScopedKey(name))
	}

	setItem(name: string, value: string): void {
		this.storage.setItem(serverScopedKey(name), String(value))
	}

	removeItem(name: string): void {
		this.storage.removeItem(serverScopedKey(name))
	}

	clear(): void {
		for (const name of this.names()) this.removeItem(name)
	}
}

/**
 * Every server shares the desktop window's one storage origin, so `localStorage` and
 * `sessionStorage` are replaced with views of the active server's keys. Every store, draft and
 * preference, including those of libraries, then stays with the server it was written for.
 */
export function scopeStorageToActiveServer(): void {
	for (const name of ['localStorage', 'sessionStorage'] as const) {
		if (window[name] instanceof ServerScopedStorage) continue
		Object.defineProperty(window, name, { configurable: true, value: new ServerScopedStorage(window[name]) })
	}
}
