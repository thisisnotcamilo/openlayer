// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	type SessionStore,
	authorizedFetch,
	beginBrowserLogin,
	completeBrowserLogin,
	deviceLogin,
	memoryStore,
} from '../src/index'
import { API_URL, type FakeApi, createFakeApi } from './fake-api'

const config = { apiUrl: API_URL }
const REDIRECT_URI = 'openlayer://oauth/callback'
const ME_URL = `${API_URL}/rpc/api/v1/auth/session/me`

let api: FakeApi
let store: SessionStore

beforeEach(() => {
	api = createFakeApi()
	store = memoryStore()
	sessionStorage.clear()
	vi.stubGlobal('fetch', api.fetch)
})

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

async function beginDesktopLogin(): Promise<string> {
	const { authorizeUrl } = await beginBrowserLogin(config, { client: 'desktop', redirectUri: REDIRECT_URI })
	const state = new URL(authorizeUrl).searchParams.get('state')
	if (state === null) throw new Error('the authorize URL carries no state')
	return state
}

describe('browser login', () => {
	it('keeps the desktop session in its store', async () => {
		// Given a desktop login that has begun
		const state = await beginDesktopLogin()
		// When the provider redirects back with the matching state
		const result = await completeBrowserLogin(config, {
			callbackUrl: `${REDIRECT_URI}?code=code-1&state=${state}`,
			client: 'desktop',
			store,
		})
		// Then the API redeemed the code with the verifier and the session is stored
		expect(result).toMatchObject({ ok: true, me: { role: 'admin', administers: true }, returnTo: null })
		expect(await store.read()).toEqual({ session: expect.stringMatching(/^ols_/) })
	})

	it('completes a desktop login after the webview reloads onto the callback route', async () => {
		// Given a desktop login that has begun
		const state = await beginDesktopLogin()
		// When the deep-link handler reloads the page, so the client module starts fresh, and the callback arrives
		vi.resetModules()
		const reloaded = await import('../src/index')
		const result = await reloaded.completeBrowserLogin(config, {
			callbackUrl: `${REDIRECT_URI}?code=code-1&state=${state}`,
			client: 'desktop',
			store,
		})
		// Then the login completes with the verifier kept from before the reload
		expect(result).toMatchObject({ ok: true })
		expect(await store.read()).toEqual({ session: expect.stringMatching(/^ols_/) })
	})

	it('refuses a callback whose state does not match, without calling the API', async () => {
		// Given a desktop login that has begun
		await beginDesktopLogin()
		// When a callback arrives with another state
		const result = await completeBrowserLogin(config, {
			callbackUrl: `${REDIRECT_URI}?code=code-1&state=forged-state-value`,
			client: 'desktop',
			store,
		})
		// Then the login is refused and the code never reached the API
		expect(result).toEqual({ ok: false, reason: 'state_mismatch' })
		expect(api.calls).toEqual(['/rpc/api/v1/auth/login/begin'])
		expect(await store.read()).toBeNull()
	})

	it('reports a cancelled sign-in at the provider as access_denied', async () => {
		const state = await beginDesktopLogin()
		const result = await completeBrowserLogin(config, {
			callbackUrl: `${REDIRECT_URI}?error=access_denied&state=${state}`,
			client: 'desktop',
			store,
		})
		expect(result).toEqual({ ok: false, reason: 'access_denied' })
		expect(api.calls).toEqual(['/rpc/api/v1/auth/login/begin'])
	})

	it.each([
		['no_account', 'no_account'],
		['not_a_member', 'not_a_member'],
		['user_disabled', 'user_disabled'],
		['id_token_invalid', 'invalid_grant'],
		['device_code_expired', 'expired'],
	])('surfaces the API refusal %s as the login failure %s', async (apiReason, failure) => {
		// Given an API that refuses the login
		api.loginRejection = apiReason
		const state = await beginDesktopLogin()
		// When the callback completes
		const result = await completeBrowserLogin(config, {
			callbackUrl: `${REDIRECT_URI}?code=code-1&state=${state}`,
			client: 'desktop',
			store,
		})
		// Then the refusal is a login failure, not a thrown error, and nothing is stored
		expect(result).toEqual({ ok: false, reason: failure })
		expect(await store.read()).toBeNull()
	})
})

describe('authorizedFetch', () => {
	it('sends the stored session as a bearer', async () => {
		const session = api.issueSession()
		await store.write({ session })
		const response = await authorizedFetch(store)(ME_URL, { method: 'POST' })
		expect(response.status).toBe(200)
		expect(await store.read()).toEqual({ session })
	})

	it('clears the store when the API answers 401', async () => {
		// Given a stored session the API has revoked
		const session = api.issueSession()
		await store.write({ session })
		api.revoke(session)
		// When a request goes out
		const response = await authorizedFetch(store)(ME_URL, { method: 'POST' })
		// Then the caller sees the 401 and the session is gone
		expect(response.status).toBe(401)
		expect(await store.read()).toBeNull()
	})
})

describe('device login', () => {
	it('honours slow_down by polling at the raised interval', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
		// Given an API that asks the client to slow down once, then completes after one more pending poll
		api.devicePolls = [{ status: 'slow_down', intervalSeconds: 10 }, { status: 'pending' }, { status: 'complete' }]
		const prompts: unknown[] = []
		// When the CLI logs in
		const login = deviceLogin(config, { client: 'cli', store, display: (prompt) => prompts.push(prompt) })
		await vi.runAllTimersAsync()
		const result = await login
		// Then the first poll waits the begin interval and later polls wait the raised one
		expect(api.devicePolledAt.map((at) => at - api.deviceBeganAt)).toEqual([5_000, 15_000, 25_000])
		expect(prompts).toEqual([
			{
				userCode: 'WXYZ-1234',
				verificationUriComplete: 'https://idp.openlayer.test/ui/v2/login/device?user_code=WXYZ-1234',
			},
		])
		expect(result).toMatchObject({ ok: true, me: { user: { id: 'user_01' } } })
		expect(await store.read()).toEqual({ session: expect.stringMatching(/^ols_/) })
	})

	it('keeps polling through an identity provider outage while the user approves', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
		// Given an API whose identity provider is unreachable for one poll while the user approves
		api.devicePolls = [{ status: 'pending' }, { status: 'unavailable' }, { status: 'complete' }]
		// When the CLI logs in
		const login = deviceLogin(config, { client: 'cli', store, display: () => {} })
		await vi.runAllTimersAsync()
		// Then the 503 costs one interval and the third poll signs the user in
		expect(await login).toMatchObject({ ok: true, me: { user: { id: 'user_01' } } })
		expect(api.devicePolledAt).toHaveLength(3)
		expect(await store.read()).toEqual({ session: expect.stringMatching(/^ols_/) })
	})

	it('ends as expired when the identity provider stays unreachable until the code expires', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
		// Given an API whose identity provider never comes back within the code lifetime
		api.devicePolls = Array.from({ length: 200 }, () => ({ status: 'unavailable' }) as const)
		// When the CLI logs in
		const login = deviceLogin(config, { client: 'cli', store, display: () => {} })
		await vi.runAllTimersAsync()
		// Then the login ends as expired after polling the whole lifetime, without throwing
		expect(await login).toEqual({ ok: false, reason: 'expired' })
		expect(api.devicePolledAt.at(-1)! - api.deviceBeganAt).toBeGreaterThanOrEqual(595_000)
	})

	it('stops when the API reports the device code expired', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
		api.devicePolls = [{ status: 'rejected', reason: 'device_code_expired' }]
		const login = deviceLogin(config, { client: 'plugin', store, display: () => {} })
		await vi.runAllTimersAsync()
		expect(await login).toEqual({ ok: false, reason: 'expired' })
		expect(await store.read()).toBeNull()
	})
})
