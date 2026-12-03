// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { memoryStore } from '../src/index'
import { AuthProvider, type AuthProviderProps, useAuth } from '../src/react'
import { API_URL, type FakeApi, createFakeApi } from './fake-api'

const ME_URL = `${API_URL}/rpc/api/v1/auth/session/me`
const CALLBACK_URL = 'https://app.openlayer.test/auth/callback'

let api: FakeApi

beforeEach(() => {
	api = createFakeApi()
	vi.stubGlobal('fetch', api.fetch)
})

afterEach(() => {
	cleanup()
	sessionStorage.clear()
	vi.unstubAllGlobals()
})

function renderAuth(props: Partial<AuthProviderProps>) {
	const wrapper = ({ children }: PropsWithChildren) => (
		<AuthProvider
			apiUrl={API_URL}
			client="web"
			redirectUri={CALLBACK_URL}
			store={null}
			postLogoutRedirectUri={null}
			{...props}
		>
			{children}
		</AuthProvider>
	)
	return renderHook(() => useAuth(), { wrapper })
}

it('keeps a cookie-mode session out of reach of script', async () => {
	// Given a signed-out web client handed a store it must never fill
	const store = memoryStore()
	const opened: string[] = []
	const { result } = renderAuth({ client: 'web', store, openUrl: (url) => void opened.push(url) })
	await waitFor(() => expect(result.current.isLoading).toBe(false))
	expect(result.current.user).toBeNull()

	// When the user signs in at the provider and comes back
	await act(() => result.current.signIn({ returnTo: '/tasks' }))
	const state = new URL(opened[0] ?? '').searchParams.get('state')
	let completion: unknown
	await act(async () => {
		completion = await result.current.completeSignIn(`${CALLBACK_URL}?code=code-1&state=${state}`)
	})

	// Then the user is signed in through the cookie alone: no token in the store or for getAccessToken
	expect(completion).toEqual({ ok: true, returnTo: '/tasks' })
	expect(result.current.user?.email).toBe('ada@openlayer.test')
	expect(api.cookie).toMatch(/^ols_/)
	expect(await result.current.getAccessToken()).toBeNull()
	expect(await store.read()).toBeNull()
	expect((await result.current.authorizedFetch(ME_URL, { method: 'POST' })).status).toBe(200)
})

it('signs out when the API answers 401', async () => {
	// Given a desktop user signed in with a stored session
	const store = memoryStore()
	const session = api.issueSession()
	await store.write({ session })
	const { result } = renderAuth({ client: 'desktop', store })
	await waitFor(() => expect(result.current.user?.id).toBe('user_01'))
	expect(await result.current.getAccessToken()).toBe(session)

	// When the session is revoked and the next request gets a 401
	api.revoke(session)
	await act(async () => {
		await result.current.authorizedFetch(ME_URL, { method: 'POST' })
	})

	// Then the store is empty and the provider reports signed out
	expect(await store.read()).toBeNull()
	expect(result.current.user).toBeNull()
	expect(result.current.isLoading).toBe(false)
	expect(result.current.role).toBeNull()
})

it('reports the member role and signs out through the provider logout page', async () => {
	// Given a web user signed in through the cookie as a member
	api.cookie = api.issueSession('member')
	const opened: string[] = []
	const { result } = renderAuth({
		client: 'web',
		postLogoutRedirectUri: 'https://app.openlayer.test/',
		openUrl: (url) => void opened.push(url),
	})

	// Then the provider reports the role without any navigation
	await waitFor(() => expect(result.current.role).toBe('member'))
	expect(result.current.administers).toBe(false)
	expect(opened).toEqual([])

	// When signing out
	await act(() => result.current.signOut())

	// Then the session is ended, the provider is signed out and the provider logout page opens
	expect(api.cookie).toBeNull()
	expect(result.current.user).toBeNull()
	expect(opened).toEqual([
		'https://idp.openlayer.test/logout?post_logout_redirect_uri=https%3A%2F%2Fapp.openlayer.test%2F',
	])
})

it('asks for a new redirect on each sign-in and redeems the code with the one it began with', async () => {
	// Given a desktop client whose loopback listener binds a new port for each sign-in
	let port = 50_000
	const redirectUri = async () => {
		port += 1
		return `http://127.0.0.1:${port}/callback`
	}
	const store = memoryStore()
	const opened: string[] = []
	const { result } = renderAuth({ client: 'desktop', store, redirectUri, openUrl: (url) => void opened.push(url) })
	await waitFor(() => expect(result.current.isLoading).toBe(false))

	// When the user starts a sign-in, abandons it, starts another and finishes that one
	await act(() => result.current.signIn())
	await act(() => result.current.signIn())
	const state = new URL(opened[1] ?? '').searchParams.get('state')
	let completion: unknown
	await act(async () => {
		completion = await result.current.completeSignIn(`tauri://localhost/auth/callback?code=code-1&state=${state}`)
	})

	// Then each sign-in began with its own redirect, and the code was redeemed with the latest one
	expect(api.begunRedirectUris).toEqual(['http://127.0.0.1:50001/callback', 'http://127.0.0.1:50002/callback'])
	expect(completion).toEqual({ ok: true, returnTo: null })
	expect((await store.read())?.session).toMatch(/^ols_/)
})
