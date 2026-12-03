// Device login and logout through openlayer-api's device flow: a code the user approves on the
// instance's sign-in page, then a daemon token, saved as the channel's creds in the
// client's folder. client.ts reads what this writes.
//
// The plugins run this source under Node's type stripping (the Claude Code server, every plugin
// test), which cannot load the API contract @openlayer/auth-client needs at runtime, so this calls
// the same procedures through the plugins' own rpc.

import { spawn } from 'node:child_process'
import { unlink } from 'node:fs/promises'

import {
	type ApiResponse,
	type Channel,
	errorMessage,
	RpcError,
	withFileLock,
	writeJsonFileAtomic,
} from '@openlayer/session-sdk-base'

import { CREDS_VERSION, type Creds, type SessionClient } from './client.ts'

/** Where a plugin reports a logout. Decision P2-9: ending the session revokes the daemon token it minted. */
export const LOGOUT_STOPS_MIRRORING =
	'Its daemon token is revoked with the session, so mirroring stops until you sign in again.'

export interface LoginUI {
	showCode: (url: string, code: string) => void
}

// The poller below is copied, with a small change (timers are unref'd so print mode can still
// exit while a login is pending), from pi-mono's OAuth device-code flow:
//   packages/ai/src/auth/oauth/device-code.ts
// Copyright (c) 2025 Mario Zechner. MIT License. See https://github.com/badlogic/pi-mono/blob/main/LICENSE
// The messages follow "openlayer: login failed: ", so they do not name openlayer again.
const CANCEL_MESSAGE = 'login cancelled'
const TIMEOUT_MESSAGE = 'the code expired'
const SLOW_DOWN_TIMEOUT_MESSAGE =
	'timed out after one or more slow_down responses. This is often caused by clock drift ' +
	'in WSL or VM environments. Please sync or restart the VM clock and try again.'
const MINIMUM_INTERVAL_MS = 1000
const DEFAULT_POLL_INTERVAL_SECONDS = 5
const SLOW_DOWN_INTERVAL_INCREMENT_MS = 5000

type PollResult<T> =
	| { status: 'pending' }
	| { status: 'slow_down'; intervalSeconds?: number }
	| { status: 'failed'; message: string }
	| { status: 'complete'; value: T }

interface PollOptions<T> {
	intervalSeconds?: number
	expiresInSeconds?: number
	waitBeforeFirstPoll?: boolean
	poll: () => Promise<PollResult<T>>
	signal: AbortSignal
}

function abortableSleep(ms: number, signal: AbortSignal, cancelMessage: string): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error(cancelMessage))
			return
		}
		const onAbort = () => {
			clearTimeout(timeout)
			reject(new Error(cancelMessage))
		}
		const timeout = setTimeout(() => {
			signal.removeEventListener('abort', onAbort)
			resolve()
		}, ms)
		timeout.unref()
		signal.addEventListener('abort', onAbort, { once: true })
	})
}

async function pollDeviceCodeFlow<T>(options: PollOptions<T>): Promise<T> {
	const deadline =
		typeof options.expiresInSeconds === 'number'
			? Date.now() + options.expiresInSeconds * 1000
			: Number.POSITIVE_INFINITY
	let intervalMs = Math.max(
		MINIMUM_INTERVAL_MS,
		Math.floor((options.intervalSeconds ?? DEFAULT_POLL_INTERVAL_SECONDS) * 1000),
	)
	let slowDownResponses = 0

	if (options.waitBeforeFirstPoll) {
		const remainingMs = deadline - Date.now()
		if (remainingMs > 0) await abortableSleep(Math.min(intervalMs, remainingMs), options.signal, CANCEL_MESSAGE)
	}

	while (Date.now() < deadline) {
		if (options.signal.aborted) throw new Error(CANCEL_MESSAGE)
		const result = await options.poll()
		if (result.status === 'complete') return result.value
		if (result.status === 'failed') throw new Error(result.message)
		if (result.status === 'slow_down') {
			slowDownResponses += 1
			intervalMs =
				typeof result.intervalSeconds === 'number' &&
				Number.isFinite(result.intervalSeconds) &&
				result.intervalSeconds > 0
					? Math.max(MINIMUM_INTERVAL_MS, Math.floor(result.intervalSeconds * 1000))
					: Math.max(MINIMUM_INTERVAL_MS, intervalMs + SLOW_DOWN_INTERVAL_INCREMENT_MS)
		}
		const remainingMs = deadline - Date.now()
		if (remainingMs <= 0) break
		await abortableSleep(Math.min(intervalMs, remainingMs), options.signal, CANCEL_MESSAGE)
	}
	throw new Error(slowDownResponses > 0 ? SLOW_DOWN_TIMEOUT_MESSAGE : TIMEOUT_MESSAGE)
}
// End of code copied from pi-mono.

type DeviceBegin = ApiResponse<'auth/device/begin'>
type DevicePoll = ApiResponse<'auth/device/poll'>
type LoginResult = Extract<DevicePoll, { status: 'complete' }>['result']

/** The API's LOGIN_REJECTED reason, else the error's message. */
function refusal(err: RpcError): string {
	const data: unknown = err.data
	const reason = typeof data === 'object' && data !== null && 'reason' in data ? data.reason : undefined
	if (reason === 'not_a_member')
		return "this account is not a member of this server's team. Ask an admin of this instance to invite you"
	return typeof reason === 'string' ? `the sign-in was refused (${reason})` : err.message
}

/** Opens the url in the default browser, on macOS and Linux. Best effort: never throws. */
export function openBrowser(url: string): void {
	const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : undefined
	if (!cmd) return
	try {
		const child = spawn(cmd, [url], { detached: true, stdio: 'ignore' })
		child.unref()
		child.on('error', () => {})
	} catch {
		// best effort only
	}
}

// ---- the login ----

interface PendingLogin {
	controller: AbortController
	url?: string
	code?: string
}

export interface DeviceLoginOptions {
	/** When true, the login only shows its link and never opens a browser. */
	noBrowser?: () => boolean
}

/** Device login and logout for a client. At most one login waits per channel. */
export function createDeviceLogin(client: SessionClient, opts: DeviceLoginOptions = {}) {
	const logins = new Map<Channel, PendingLogin>()

	/** The login waiting on this channel, if any, with its url and code once shown. */
	function pendingLogin(channel: Channel): Omit<PendingLogin, 'controller'> | undefined {
		return logins.get(channel)
	}

	/** Stops a pending login for this channel, if any: its calls end and it writes nothing. */
	function abortLogin(channel: Channel): void {
		logins.get(channel)?.controller.abort()
		logins.delete(channel)
	}

	/** Resolves to undefined if abortLogin (logout) stops it. */
	async function startDeviceLogin(channel: Channel, ui: LoginUI): Promise<Creds | undefined> {
		abortLogin(channel)
		const login: PendingLogin = { controller: new AbortController() }
		logins.set(channel, login)
		const signal = login.controller.signal
		const paths = client.paths()
		try {
			const approved = await approve(channel, login, ui)
			const creds = await credsFor(channel, approved, signal)
			// logout removes the creds under this lock, so it either stops this write or undoes it.
			await withFileLock(paths.lock(channel), async () => {
				signal.throwIfAborted()
				await writeJsonFileAtomic(paths.session(channel), creds)
			})
			await client.saveChannel(channel)
			signal.throwIfAborted()
			return creds
		} catch (err) {
			if (signal.aborted) return undefined
			throw err
		} finally {
			if (logins.get(channel) === login) logins.delete(channel)
		}
	}

	/** Shows a device code and waits for the user to approve it on the instance's sign-in page. */
	async function approve(channel: Channel, login: PendingLogin, ui: LoginUI): Promise<LoginResult> {
		const signal = login.controller.signal
		const device = await client
			.rpc<DeviceBegin>(channel, 'api', 'auth/device/begin', { client: 'plugin' }, undefined, signal)
			.catch((err: unknown) => {
				throw err instanceof RpcError ? new Error(`could not start: HTTP ${err.status}`) : err
			})
		signal.throwIfAborted()
		login.url = device.verificationUriComplete
		login.code = device.userCode
		ui.showCode(device.verificationUriComplete, device.userCode)
		if (!opts.noBrowser?.()) openBrowser(device.verificationUriComplete)
		return pollDeviceCodeFlow<LoginResult>({
			intervalSeconds: device.intervalSeconds,
			expiresInSeconds: (device.expiresAt - Date.now()) / 1000,
			waitBeforeFirstPoll: true,
			signal,
			poll: async () => {
				try {
					const poll = await client.rpc<DevicePoll>(
						channel,
						'api',
						'auth/device/poll',
						{ client: 'plugin', deviceCode: device.deviceCode },
						undefined,
						signal,
					)
					if (poll.status === 'complete') return { status: 'complete', value: poll.result }
					return poll.status === 'slow_down'
						? { status: 'slow_down', intervalSeconds: poll.intervalSeconds }
						: { status: 'pending' }
				} catch (err) {
					if (err instanceof RpcError && err.code === 'LOGIN_REJECTED')
						return { status: 'failed', message: refusal(err) }
					// The device code outlives a short identity provider outage, so the user's approval still lands.
					if (err instanceof RpcError && err.code === 'IDENTITY_PROVIDER_UNAVAILABLE')
						return { status: 'pending' }
					throw err
				}
			},
		})
	}

	/** The creds to save: who signed in, the session, and a daemon token for this host. */
	async function credsFor(channel: Channel, approved: LoginResult, signal: AbortSignal): Promise<Creds> {
		const session = sessionOf(approved)
		const daemonHostId = await client.hostId(channel)
		const daemon = await client.rpc<{ token: string }>(
			channel,
			'api',
			'auth/daemon/token/create',
			{ hostId: daemonHostId },
			session,
			signal,
		)
		return {
			version: CREDS_VERSION,
			channel,
			email: approved.me.user.email,
			userId: approved.me.user.id,
			session,
			daemonToken: daemon.token,
			daemonHostId,
		}
	}

	/** Ends the saved session at the API, then deletes the creds. A session the API already refuses is signed out. */
	async function logout(channel: Channel): Promise<void> {
		abortLogin(channel)
		const paths = client.paths()
		await withFileLock(paths.lock(channel), async () => {
			const creds = await client.readCreds(channel)
			if (creds) {
				await client.rpc(channel, 'api', 'auth/session/end', {}, creds.session).catch((err: unknown) => {
					if (err instanceof RpcError && err.status === 401) return
					throw new Error(
						`the API did not end the session (${errorMessage(err)}). The saved login is kept, so you can sign out again once the API answers. Deleting it now would leave the session and its daemon token active.`,
						{ cause: err },
					)
				})
			}
			await unlink(paths.session(channel)).catch(() => {})
		})
	}

	return { pendingLogin, abortLogin, startDeviceLogin, logout }
}

/** A device login's session. Only web and cloud logins answer without one: theirs is a cookie. */
function sessionOf(approved: LoginResult): string {
	if (approved.session === null) throw new Error('the API answered the device login without a session')
	return approved.session
}
