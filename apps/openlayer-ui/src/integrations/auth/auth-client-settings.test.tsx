import { createHash } from 'node:crypto'

import type { StoredSession } from '@openlayer/auth-client'
import { AuthProvider, useAuth } from '@openlayer/auth-client/react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { invoke, openUrl } = vi.hoisted(() => ({ invoke: vi.fn(), openUrl: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }))

import { authClientSettings } from './auth-client-settings'

type DesktopWindow = Window & { __TAURI__?: unknown }

const API_URL = 'https://api.openlayer.test'
const LOOPBACK_REDIRECT = 'http://127.0.0.1:49152/callback'
const SESSION = 'ols_desktop_1'
const ME = {
	user: {
		id: 'user_01',
		email: 'ada@openlayer.test',
		firstName: 'Ada',
		lastName: 'Lovelace',
		profilePictureUrl: null,
		displayName: 'Ada Lovelace',
	},
	role: 'admin',
	administers: true,
}

/** The native app's keychain item, written only through the session_keychain commands. */
let keychainItem: StoredSession | null
/** What the last auth.login.begin asked the provider for. */
let begun: { redirectUri: string; codeChallenge: string; state: string } | null

function nativeApp(command: string, args?: { session?: StoredSession }): unknown {
	if (command === 'begin_loopback_redirect') return LOOPBACK_REDIRECT
	if (command === 'session_keychain_read') return keychainItem
	if (command === 'session_keychain_write') keychainItem = args?.session ?? null
	else if (command === 'session_keychain_clear') keychainItem = null
	else throw new Error(`unexpected command ${command}`)
	return null
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const refusal = (code: string, data?: unknown) => json({ defined: true, code, status: 401, message: code, data }, 401)

/** The API's auth procedures: a code is redeemed only with the PKCE verifier and redirect it began with. */
async function api(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const request = new Request(input, init)
	const procedure = new URL(request.url).pathname.replace('/rpc/api/v1', '')
	const text = await request.text()
	const body = text === '' ? {} : JSON.parse(text)
	const signedIn = request.headers.get('authorization') === `Bearer ${SESSION}`
	if (procedure === '/auth/session/me') return signedIn ? json(ME) : refusal('UNAUTHORIZED')
	if (procedure === '/auth/login/begin') {
		begun = body
		return json({ authorizeUrl: `https://auth.openlayer.test/oauth/v2/authorize?state=${body.state}` })
	}
	if (procedure === '/auth/login/complete') {
		const challenge = createHash('sha256').update(body.codeVerifier).digest('base64url')
		if (challenge !== begun?.codeChallenge || body.redirectUri !== begun.redirectUri)
			return refusal('LOGIN_REJECTED', { reason: 'invalid_grant' })
		return json({ session: SESSION, idleExpiresAt: 1, expiresAt: 2, me: ME })
	}
	if (procedure === '/auth/session/end')
		return signedIn
			? json({ identityProviderLogoutUrl: 'https://auth.openlayer.test/logout' })
			: refusal('UNAUTHORIZED')
	throw new Error(`unexpected procedure ${procedure}`)
}

/** One webview lifetime: a reload or a restart of the app mounts the provider again. */
function mountDesktopApp() {
	const settings = authClientSettings()
	const wrapper = ({ children }: PropsWithChildren) => (
		<AuthProvider apiUrl={API_URL} {...settings}>
			{children}
		</AuthProvider>
	)
	return renderHook(() => useAuth(), { wrapper })
}

beforeEach(() => {
	;(window as DesktopWindow).__TAURI__ = {}
	keychainItem = null
	begun = null
	invoke.mockImplementation(async (command: string, args?: { session?: StoredSession }) => nativeApp(command, args))
	vi.stubGlobal('fetch', api)
})

afterEach(() => {
	cleanup()
	sessionStorage.clear()
	delete (window as DesktopWindow).__TAURI__
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
	vi.clearAllMocks()
})

it('signs the desktop in through the loopback redirect and keeps the session in the keychain', async () => {
	// Given the desktop app with an empty keychain
	const firstLoad = mountDesktopApp()
	await waitFor(() => expect(firstLoad.result.current.isLoading).toBe(false))
	expect(firstLoad.result.current.user).toBeNull()

	// When the user signs in
	await act(() => firstLoad.result.current.signIn())

	// Then the login begins with the loopback listener's redirect and opens in the system browser
	expect(begun?.redirectUri).toBe(LOOPBACK_REDIRECT)
	expect(openUrl).toHaveBeenCalledWith(`https://auth.openlayer.test/oauth/v2/authorize?state=${begun?.state}`)

	// When the listener receives the callback and reloads the webview onto the callback route
	firstLoad.unmount()
	const callbackLoad = mountDesktopApp()
	let completion: unknown
	await act(async () => {
		completion = await callbackLoad.result.current.completeSignIn(
			`tauri://localhost/auth/callback?code=code-1&state=${begun?.state}`,
		)
	})

	// Then the pending login survived the reload, and the session went into the keychain
	expect(completion).toEqual({ ok: true, returnTo: null })
	expect(callbackLoad.result.current.user?.email).toBe('ada@openlayer.test')
	expect(keychainItem).toEqual({ session: SESSION })

	// When the app restarts
	callbackLoad.unmount()
	const restarted = mountDesktopApp()

	// Then the keychain session signs it in again
	await waitFor(() => expect(restarted.result.current.user?.email).toBe('ada@openlayer.test'))
	expect(await restarted.result.current.getAccessToken()).toBe(SESSION)

	// When the user signs out
	openUrl.mockClear()
	await act(() => restarted.result.current.signOut())

	// Then the keychain entry is gone and no browser opens
	expect(keychainItem).toBeNull()
	expect(restarted.result.current.user).toBeNull()
	expect(openUrl).not.toHaveBeenCalled()
})

it('redirects through the custom scheme when the build selects it', () => {
	// Given a desktop build made with VITE_PUBLIC_DESKTOP_SIGN_IN_REDIRECT=custom-scheme for a stage
	// whose deep-link scheme is openlayer-beta
	vi.stubEnv('VITE_PUBLIC_DESKTOP_SIGN_IN_REDIRECT', 'custom-scheme')
	vi.stubEnv('VITE_PUBLIC_DEEP_LINK_SCHEME', 'openlayer-beta')

	// Then the login redirects to that scheme, and no loopback listener is involved
	expect(authClientSettings().redirectUri).toBe('openlayer-beta://oauth/callback')

	// Given a build with a value it does not know, it refuses to start rather than guess
	vi.stubEnv('VITE_PUBLIC_DESKTOP_SIGN_IN_REDIRECT', 'custom_scheme')
	expect(() => authClientSettings()).toThrow()
})
