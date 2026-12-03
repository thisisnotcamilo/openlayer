import type { ActiveServer, ConnectedServer, RegistryError, ServersFile } from '@openlayer/openlayer-electron-rpc'
import { type InvokeArgs, invoke } from '@tauri-apps/api/core'

export type { ServerOrigins, ServerProfile } from '@openlayer/openlayer-electron-rpc'

export type ServerRegistryError =
	| RegistryError
	// Tauri rejects with a plain string when it refuses the arguments before the command runs.
	| { kind: 'rejected'; message: string }

async function invokeRegistry<T>(command: string, args?: Record<string, unknown>): Promise<T> {
	try {
		return await invoke<T>(command, args)
	} catch (error) {
		throw typeof error === 'object' && error !== null && 'kind' in error
			? (error as ServerRegistryError)
			: ({ kind: 'rejected', message: String(error) } satisfies ServerRegistryError)
	}
}

// Captured on import, before main.tsx swaps in the server-scoped view, so the marker belongs to the tab.
const tabStorage = window.sessionStorage
const DOCUMENT_SERVER_KEY = 'openlayer:document-server'

function recordNextDocumentServer(serverId: string | null): boolean {
	try {
		if (serverId === null) tabStorage.removeItem(DOCUMENT_SERVER_KEY)
		else tabStorage.setItem(DOCUMENT_SERVER_KEY, serverId)
		return tabStorage.getItem(DOCUMENT_SERVER_KEY) === serverId
	} catch {
		return false
	}
}

/**
 * Called by main.tsx with the server servers_active connected, or null. The native side builds each
 * document's CSP from the server servers_active last connected, so a document loaded before that
 * answer carries no server's policy and must load once more. True means reload now.
 */
export function documentNeedsReload(connectedId: string | null): boolean {
	if (connectedId === null) {
		recordNextDocumentServer(null)
		return false
	}
	if (tabStorage.getItem(DOCUMENT_SERVER_KEY) === connectedId) return false
	// A marker that can't be written would reload forever, so the app then runs on this document.
	return recordNextDocumentServer(connectedId)
}

let isLeavingServer = false

/**
 * `invoke` for the commands the native side answers for its connected server: the session keychain
 * entry, the daemons and the host id. Refused once this window started switching servers, because
 * the native side may by then answer for the next server.
 */
export function invokeForConnectedServer<T>(command: string, args?: InvokeArgs): Promise<T> {
	if (isLeavingServer) return Promise.reject(new Error(`${command} was not sent: this window is switching servers`))
	return invoke<T>(command, args)
}

export const listServers = () => invokeRegistry<ServersFile>('servers_list')
export const addServer = (baseUrl: string, label: string) =>
	invokeRegistry<ConnectedServer>('servers_add', { baseUrl, label })
export const activateServer = (id: string) => invokeRegistry<null>('servers_activate', { id })
export const readActiveServer = () => invokeRegistry<ActiveServer | null>('servers_active')

/**
 * Makes `id` the active server and loads a new document for it, at the root, since routes name
 * another server's data. servers_activate clears the native side's connected server, and only
 * servers_active sets it again, so this page calls it before navigating: the next document's CSP,
 * session and daemons then belong to `id`. No session, daemon or keychain command may run in between,
 * which invokeForConnectedServer enforces for this page's background work.
 */
export async function switchToServer(id: string): Promise<void> {
	isLeavingServer = true
	try {
		await activateServer(id)
	} catch (error) {
		isLeavingServer = false
		throw error
	}
	// A server that fails here is shown with its problem by the next document's own servers_active.
	const active = await readActiveServer().catch(() => null)
	recordNextDocumentServer(active?.connection.kind === 'connected' ? active.profile.id : null)
	window.location.assign('/')
}

export function isServerRegistryError(error: unknown): error is ServerRegistryError {
	return typeof error === 'object' && error !== null && 'kind' in error
}

const shortHash = (hash: string) => hash.slice(0, 12)

export function describeServerProblem(problem: ServerRegistryError): { title: string; detail: string } {
	switch (problem.kind) {
		case 'unreachable':
		case 'notOpenlayer':
			return { title: `Could not connect to ${problem.profile.label}`, detail: problem.reason }
		case 'incompatibleContract':
			return {
				title: `${problem.profile.label} runs a different openlayer version`,
				detail: `Server ${shortHash(problem.serverHash)} · this app ${shortHash(problem.appHash)}. Choose another server, or use the openlayer build that matches this one.`,
			}
		case 'invalidBaseUrl':
			return { title: `Could not use ${problem.baseUrl || 'that address'}`, detail: problem.reason }
		case 'unknownServer':
			return { title: 'Could not find that server', detail: 'It is no longer in your server list.' }
		case 'malformed':
			return {
				title: 'Could not read your server list',
				detail: `${problem.message.replace(/\.$/, '')}. Fix ${problem.path} and reopen openlayer.`,
			}
		case 'storage':
			return { title: 'Could not save your server list', detail: `${problem.message} (${problem.path})` }
		case 'rejected':
			return { title: 'Could not change servers', detail: problem.message }
	}
}
