import { StrictMode } from 'react'
import ReactDOM from 'react-dom/client'

import './styles.css'
import { AddServerScreen } from '@/components/servers/AddServerScreen'
import {
	documentNeedsReload,
	isServerRegistryError,
	listServers,
	readActiveServer,
	type ServerRegistryError,
} from '@/integrations/tauri/servers'
import { scopeStorageToActiveServer, setActiveServer } from '@/lib/active-server'
import { isTauri } from '@/lib/utils'

/**
 * The desktop app learns its server's origins at runtime, so the app modules, which read them at
 * import time, load only after the active server passed discovery.
 */
async function start(): Promise<void> {
	if (!isTauri()) {
		await import('./app-main')
		return
	}
	let problem: ServerRegistryError | null = null
	try {
		const active = await readActiveServer()
		if (active?.connection.kind === 'connected') {
			if (documentNeedsReload(active.profile.id)) {
				window.location.reload()
				return
			}
			setActiveServer({ profile: active.profile, origins: active.connection.origins })
			scopeStorageToActiveServer()
			await import('./app-main')
			return
		}
		if (active) problem = { ...active.connection, profile: active.profile }
	} catch (error) {
		if (!isServerRegistryError(error)) throw error
		problem = error
	}
	documentNeedsReload(null)
	const list = await listServers().catch(() => null)
	const rootElement = document.getElementById('app')
	if (!rootElement) return
	ReactDOM.createRoot(rootElement).render(
		<StrictMode>
			<AddServerScreen problem={problem} servers={list?.servers ?? []} activeId={list?.active ?? null} />
		</StrictMode>,
	)
}

void start()
