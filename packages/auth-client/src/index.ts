// The one client-side login for openlayer-ui (web and desktop), the CLI and the session
// plugins. Clients know only the API origin: the API talks to the identity provider. No refresh token
// exists, so a session is one opaque string and a 401 means signed out.

import { safe } from '@orpc/client'

import { type AuthApi, type LoginResult, type Me, type Transport, createAuthApi } from './api'

export type { Me, Transport } from './api'

export interface AuthClientConfig {
	/** The API origin, for example https://openlayer.<tailnet>.ts.net */
	readonly apiUrl: string
}

export type BrowserClient = 'web' | 'desktop'
export type DeviceClient = 'cli' | 'plugin'

export interface StoredSession {
	readonly session: string
}

/** Where a bearer client keeps its session. The web keeps none: its session is an httpOnly cookie. */
export interface SessionStore {
	read(): Promise<StoredSession | null>
	write(value: StoredSession): Promise<void>
	clear(): Promise<void>
}

export type LoginFailure =
	| 'state_mismatch'
	| 'no_account'
	| 'not_a_member'
	| 'user_disabled'
	| 'invalid_grant'
	| 'access_denied'
	| 'expired'

export interface LoginRefusal {
	readonly ok: false
	readonly reason: LoginFailure
}

export interface DevicePrompt {
	readonly userCode: string
	readonly verificationUriComplete: string
}

export function memoryStore(): SessionStore {
	let held: StoredSession | null = null
	return {
		read: async () => held,
		write: async (value) => {
			held = value
		},
		clear: async () => {
			held = null
		},
	}
}

interface PendingLogin {
	readonly state: string
	readonly codeVerifier: string
	readonly redirectUri: string
	readonly returnTo: string | null
}

interface PendingLoginSlot {
	put(pending: PendingLogin): void
	take(): PendingLogin | null
}

const PENDING_LOGIN_KEY = 'openlayer.auth.pendingLogin'

const sessionStorageSlot: PendingLoginSlot = {
	put: (pending) => sessionStorage.setItem(PENDING_LOGIN_KEY, JSON.stringify(pending)),
	take: () => {
		const stashed = sessionStorage.getItem(PENDING_LOGIN_KEY)
		sessionStorage.removeItem(PENDING_LOGIN_KEY)
		return stashed === null ? null : (JSON.parse(stashed) as PendingLogin)
	},
}

/**
 * The pending login must survive one navigation: a web page reloads on the provider's redirect, and
 * the desktop deep-link handler reloads the webview onto the callback route.
 */
const PENDING_LOGIN_SLOTS: Record<BrowserClient, PendingLoginSlot> = {
	web: sessionStorageSlot,
	desktop: sessionStorageSlot,
}

/** The API's LOGIN_REJECTED reasons. A reason this client does not know is a refused grant. */
const LOGIN_FAILURE_BY_REASON = new Map<string, LoginFailure>([
	['no_account', 'no_account'],
	['not_a_member', 'not_a_member'],
	['user_disabled', 'user_disabled'],
	['invalid_grant', 'invalid_grant'],
	['id_token_invalid', 'invalid_grant'],
	['access_denied', 'access_denied'],
	['device_code_expired', 'expired'],
])

const refused = (reason: string): LoginRefusal => ({
	ok: false,
	reason: LOGIN_FAILURE_BY_REASON.get(reason) ?? 'invalid_grant',
})

function base64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '')
}

const randomToken = () => base64Url(crypto.getRandomValues(new Uint8Array(32)))

async function codeChallengeOf(codeVerifier: string): Promise<string> {
	return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier))))
}

/** Login calls carry no session. A web login needs credentials to store the cookie from the cross-origin answer. */
const publicApi = (config: AuthClientConfig): AuthApi =>
	createAuthApi(config.apiUrl, (input, init) => fetch(input, { ...init, credentials: 'include' }))

async function keepSession(store: SessionStore | null, result: LoginResult): Promise<void> {
	if (store === null || result.session === null) return
	await store.write({ session: result.session })
}

/**
 * Makes a PKCE pair and `state`, asks the API for the authorize URL and keeps the pair for the
 * callback. The caller navigates (web) or opens the system browser (desktop).
 */
export async function beginBrowserLogin(
	config: AuthClientConfig,
	input: { client: BrowserClient; redirectUri: string; returnTo?: string },
): Promise<{ authorizeUrl: string }> {
	const codeVerifier = randomToken()
	const state = randomToken()
	const { authorizeUrl } = await publicApi(config).auth.login.begin({
		client: input.client,
		redirectUri: input.redirectUri,
		codeChallenge: await codeChallengeOf(codeVerifier),
		state,
	})
	PENDING_LOGIN_SLOTS[input.client].put({
		state,
		codeVerifier,
		redirectUri: input.redirectUri,
		returnTo: input.returnTo ?? null,
	})
	return { authorizeUrl }
}

/** Checks `state`, then redeems the code through the API. A bearer client's session goes to its store. */
export async function completeBrowserLogin(
	config: AuthClientConfig,
	input: { callbackUrl: string; client: BrowserClient; store: SessionStore | null },
): Promise<{ ok: true; me: Me; returnTo: string | null } | LoginRefusal> {
	const callback = new URL(input.callbackUrl).searchParams
	const pending = PENDING_LOGIN_SLOTS[input.client].take()
	if (pending === null || callback.get('state') !== pending.state) return { ok: false, reason: 'state_mismatch' }
	const providerError = callback.get('error')
	if (providerError === 'access_denied') return { ok: false, reason: 'access_denied' }
	const code = callback.get('code')
	if (code === null) throw new Error(`The sign-in callback carries no code (${providerError ?? 'no error'})`)
	const outcome = await safe(
		publicApi(config).auth.login.complete({
			client: input.client,
			redirectUri: pending.redirectUri,
			code,
			codeVerifier: pending.codeVerifier,
		}),
	)
	if (outcome.isDefined && outcome.error.code === 'LOGIN_REJECTED') return refused(outcome.error.data.reason)
	if (!outcome.isSuccess) throw outcome.error
	await keepSession(input.store, outcome.data)
	return { ok: true, me: outcome.data.me, returnTo: pending.returnTo }
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
	return new Promise((resolve, reject) => {
		const abort = () => {
			clearTimeout(timer)
			reject(signal?.reason)
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', abort)
			resolve()
		}, ms)
		if (signal?.aborted) abort()
		else signal?.addEventListener('abort', abort, { once: true })
	})
}

/** Device grant through the API: shows the code, polls at the API's interval, writes the session to `store`. */
export async function deviceLogin(
	config: AuthClientConfig,
	input: {
		client: DeviceClient
		store: SessionStore
		display: (prompt: DevicePrompt) => void
		signal?: AbortSignal
	},
): Promise<{ ok: true; me: Me } | LoginRefusal> {
	const api = publicApi(config)
	const device = await api.auth.device.begin({ client: input.client }, { signal: input.signal })
	input.display({ userCode: device.userCode, verificationUriComplete: device.verificationUriComplete })
	let intervalSeconds = device.intervalSeconds
	while (Date.now() < device.expiresAt) {
		await sleep(intervalSeconds * 1000, input.signal)
		const outcome = await safe(
			api.auth.device.poll({ client: input.client, deviceCode: device.deviceCode }, { signal: input.signal }),
		)
		if (outcome.isDefined && outcome.error.code === 'LOGIN_REJECTED') return refused(outcome.error.data.reason)
		// The device code outlives a short identity provider outage, so the user's approval still lands.
		if (outcome.isDefined && outcome.error.code === 'IDENTITY_PROVIDER_UNAVAILABLE') continue
		if (!outcome.isSuccess) throw outcome.error
		const poll = outcome.data
		if (poll.status === 'complete') {
			await keepSession(input.store, poll.result)
			return { ok: true, me: poll.result.me }
		}
		if (poll.status === 'slow_down') intervalSeconds = Math.max(intervalSeconds, poll.intervalSeconds)
	}
	return { ok: false, reason: 'expired' }
}

/**
 * The one transport for oRPC, Electric and durable streams. A stored session goes out as a bearer;
 * without one the request carries cookies. A 401 to the stored session clears it.
 */
export function authorizedFetch(store: SessionStore | null): Transport {
	return async (input, init) => {
		const stored = store === null ? null : await store.read()
		if (store === null || stored === null) return fetch(input, { ...init, credentials: 'include' })
		// One constructor call per input type: Bun's Request overloads take no union.
		const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init)
		request.headers.set('authorization', `Bearer ${stored.session}`)
		const response = await fetch(request)
		// A 401 that races a new sign-in must not clear the new session.
		if (response.status === 401 && (await store.read())?.session === stored.session) await store.clear()
		return response
	}
}

/**
 * Ends the session (auth.session.end) and clears the store. A session the API already refuses is
 * signed out, and then there is no provider logout URL.
 */
export async function signOut(
	config: AuthClientConfig,
	input: { store: SessionStore | null; postLogoutRedirectUri: string | null },
): Promise<{ identityProviderLogoutUrl: string | null }> {
	const api = createAuthApi(config.apiUrl, authorizedFetch(input.store))
	const outcome = await safe(api.auth.session.end({ postLogoutRedirectUri: input.postLogoutRedirectUri }))
	if (!outcome.isSuccess && !(outcome.isDefined && outcome.error.code === 'UNAUTHORIZED')) throw outcome.error
	await input.store?.clear()
	return { identityProviderLogoutUrl: outcome.isSuccess ? outcome.data.identityProviderLogoutUrl : null }
}
