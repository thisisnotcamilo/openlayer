// The plugin's folder under OPENLAYER_HOME, its log, and its openlayer client. The
// client and the login are @openlayer/session-sdk-auth's. Claude Code keeps its own logins and
// host id, apart from the daemon's.

import { homedir } from 'node:os'
import { join } from 'node:path'

import { createDeviceLogin, createSessionClient } from '@openlayer/session-sdk-auth'
import {
	type Channel,
	errorMessage,
	logLine,
	readJsonFile,
	setBuiltChannel,
	writeJsonFileAtomic,
} from '@openlayer/session-sdk-base'

function openlayerHome(): string {
	return process.env.OPENLAYER_HOME || join(homedir(), '.openlayer', 'openlayer')
}

function pluginDir(): string {
	return join(openlayerHome(), 'claude-code')
}

/** A task's files, shared with the openlayer daemon and the other plugins. `<cwd>/.openlayer/tasks/<slug>` links here. */
export function artifactsDir(taskId: string): string {
	return join(openlayerHome(), 'artifacts', taskId)
}

export function bindingsDir(channel: Channel): string {
	return join(pluginDir(), 'bindings', channel)
}

/** Claims on web actions, shared by every Claude Code process on this machine. */
export function claimsDir(): string {
	return join(pluginDir(), 'claims')
}

/** Every task folder link this plugin made, so worktree detection never counts one as the worktree's own. */
export function linksPath(): string {
	return join(pluginDir(), 'task-links.jsonl')
}

/** `/openlayer attach` before a session links, by folder: kept across restarts. */
export function pendingAttachPath(): string {
	return join(pluginDir(), 'pending-attach.json')
}

/**
 * The server's socket, named after the Claude Code process that started it, which is how the mod
 * finds it. Kept short: a Unix socket path must stay near 100 bytes.
 */
export function socketPath(claudePid: number): string {
	return join(pluginDir(), 'run', `${claudePid}.sock`)
}

/** The last server whose discovery document was read, so a start without network still finds it. */
function discoveredServerPath(): string {
	return join(pluginDir(), 'server.json')
}

interface DiscoveredServer {
	url: string
	api: string
	sync: string
	app: string
}

async function readDiscoveryDocument(url: string): Promise<DiscoveredServer> {
	const discoveryUrl = `${url}/.well-known/openlayer`
	// A redirect could hand discovery, and later the session token, to another host.
	const res = await fetch(discoveryUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) })
	if (!res.ok) throw new Error(`${discoveryUrl} answered HTTP ${res.status}`)
	const doc = (await res.json().catch(() => null)) as Record<string, unknown> | null
	const host = new URL(url).host
	const origin = (field: string): string => {
		const value = doc?.[field]
		const parsed = typeof value === 'string' && URL.canParse(value) ? new URL(value) : undefined
		if (!parsed) throw new Error(`${discoveryUrl} is not an openlayer discovery document: no ${field}`)
		// As the desktop app does: every origin stays on the host the user named.
		if (parsed.hostname !== new URL(url).hostname)
			throw new Error(`${discoveryUrl} names ${field} on ${parsed.host}, not on ${host}`)
		return parsed.origin
	}
	return { url, api: origin('apiOrigin'), sync: origin('syncOrigin'), app: origin('appOrigin') }
}

/**
 * Gives the prod channel the origins that OPENLAYER_URL's discovery document names. With no
 * OPENLAYER_URL, or when the server cannot be read, the last server read stands in. Never throws.
 */
export async function discoverServer(env: Record<string, string | undefined> = process.env): Promise<void> {
	const configured = env.OPENLAYER_URL?.trim().replace(/\/+$/, '')
	const cached = await readJsonFile<DiscoveredServer>(discoveredServerPath())
	const url = configured || cached?.url
	if (!url) return
	try {
		const server = await readDiscoveryDocument(url)
		setBuiltChannel('prod', server)
		await writeJsonFileAtomic(discoveredServerPath(), server)
	} catch (err) {
		log(`discovery: ${errorMessage(err)}`)
		if (cached?.url === url) setBuiltChannel('prod', cached)
	}
}

export function logFilePath(): string {
	return join(pluginDir(), 'logs', 'claude-code-openlayer.log')
}

/** Appends a timestamped line to the log file. Best effort; never throws. */
export function log(line: string): void {
	logLine(logFilePath(), `${new Date().toISOString()} ${process.pid} ${line}`)
}

/** Runs fn, logging instead of throwing: for work whose failure must not reach Claude Code. */
export async function guard<T>(name: string, fn: () => T): Promise<Awaited<T> | undefined> {
	try {
		return await fn()
	} catch (err) {
		log(`${name}: ${errorMessage(err)}`)
		return undefined
	}
}

export const client = createSessionClient({
	dir: pluginDir,
	log,
	loginHint: 'Run /openlayer login.',
	stashKey: 'openlayer.claude-code.v1',
})

export const login = createDeviceLogin(client, {
	noBrowser: () => process.env.OPENLAYER_CLAUDE_NO_BROWSER === '1',
})

/** How long the exit waits for queued updates to go out. Claude Code sends SIGTERM soon after SIGINT. */
export const FLUSH_MS = 5000

/** How often the host heartbeat beats. openlayer-daemon beats every 15 s; the web app calls a host stale after 30 s. */
export const HEARTBEAT_MS = 15_000

/** The coding agent openlayer files these sessions under: not launchable, so the web never offers fork or continue. */
export const CODING_AGENT = 'claude-code' as const
