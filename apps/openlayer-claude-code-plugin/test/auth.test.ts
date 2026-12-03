// The mirror's session client and device login (src/config.ts, built on @openlayer/session-sdk-auth)
// against the mock openlayer-api: device login end to end (pending, slow_down, success), a refused
// non-member, daemon mint, creds file mode 0600 and atomic writes, a refused session as login
// required, logout ending the session, and the PAT path scrubbing process.env.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'

import type { Creds, LoginUI } from '@openlayer/session-sdk-auth'
import { type Channel, LoginRequiredError, RpcError } from '@openlayer/session-sdk-base'

import { client, login as deviceLogin } from '../src/config.ts'
import { waitFor } from './helpers/claude.ts'
import { type MockCloud, startMockCloud } from './helpers/mock-cloud.ts'

const { apiRpc, daemonToken, getPat, identity, remintDaemonToken, withDaemonToken } = client
const { abortLogin, logout, pendingLogin, startDeviceLogin } = deviceLogin
const sessionFilePath = (channel: Channel) => client.paths().session(channel)
const sessionLockPath = (channel: Channel) => client.paths().lock(channel)

function withEnv(t: TestContext, vars: Record<string, string | undefined>): void {
	const prev = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]))
	const apply = (values: Record<string, string | undefined>) => {
		for (const [key, value] of Object.entries(values)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
	apply(vars)
	t.after(() => apply(prev))
}

const CHANNEL: Channel = 'local'
const STASH_KEY = Symbol.for('openlayer.claude-code.v1')

/** The client's PAT and daemon-token stash lives on globalThis, so tests must clear it by hand. */
function resetGlobalStash(): void {
	delete (globalThis as Record<symbol, unknown>)[STASH_KEY]
}

/** Fresh mock cloud, fresh OPENLAYER_HOME, no leftover PAT or stash from an earlier test. */
async function setUpChannel(t: TestContext, member = true): Promise<{ channel: Channel; cloud: MockCloud }> {
	resetGlobalStash()
	delete process.env.OPENLAYER_PAT
	const home = await mkdtemp(join(tmpdir(), 'claude-code-auth-'))
	const cloud = await startMockCloud(0, { member })
	t.after(() => cloud.close())
	withEnv(t, { OPENLAYER_HOME: home, OPENLAYER_API_URL: cloud.url })
	return { channel: CHANNEL, cloud }
}

/** A LoginUI that records shown codes. */
function fakeUI(): { ui: LoginUI; codes: { url: string; code: string }[] } {
	const codes: { url: string; code: string }[] = []
	const ui: LoginUI = {
		showCode(url, code) {
			codes.push({ url, code })
		},
	}
	return { ui, codes }
}

const calls = (cloud: MockCloud, route: string) => cloud.requests.filter((r) => r.path === `/rpc/api/v1/${route}`)

const savedCreds = (channel: Channel) => JSON.parse(readFileSync(sessionFilePath(channel), 'utf8')) as Creds

test('startDeviceLogin: pending, then slow_down, then success; saves 0600 creds with no leftover tmp files', async (t) => {
	const { channel, cloud } = await setUpChannel(t)
	cloud.state.nextDeviceScript = ['pending', 'slow_down']
	const { ui, codes } = fakeUI()

	const creds = await startDeviceLogin(channel, ui)

	assert.ok(creds)
	assert.equal(creds.channel, channel)
	assert.equal(creds.email, cloud.state.email)
	assert.equal(codes.length, 1)
	assert.match(codes[0]!.url, /^https:\/\/example\.invalid\/ui\/v2\/login\/device\?user_code=/)
	assert.equal(calls(cloud, 'auth/device/poll').length, 3) // pending, slow_down, success
	assert.ok(cloud.state.sessions.has(creds.session), 'the saved session is the one the API issued')

	const path = sessionFilePath(channel)
	assert.equal(statSync(path).mode & 0o777, 0o600)
	assert.deepEqual(savedCreds(channel), creds)
	const leftoverTmp = readdirSync(dirname(path)).filter((name) => name.endsWith('.tmp'))
	assert.deepEqual(leftoverTmp, [])

	const [mint] = calls(cloud, 'auth/daemon/token/create')
	assert.deepEqual(mint?.body, { hostId: creds.daemonHostId })
})

test('startDeviceLogin: keeps polling through a 503 IDENTITY_PROVIDER_UNAVAILABLE and signs in on the next poll', async (t) => {
	// Given an API whose identity provider is unreachable for one poll while the user approves
	const { channel, cloud } = await setUpChannel(t)
	cloud.state.nextDeviceScript = ['pending']
	const { ui } = fakeUI()
	const login = startDeviceLogin(channel, ui)
	await waitFor('the first poll', () => calls(cloud, 'auth/device/poll').length === 1)
	cloud.fail({ route: 'device/poll', status: 503, code: 'IDENTITY_PROVIDER_UNAVAILABLE' })

	// When the login runs on
	const creds = await login

	// Then the 503 poll is followed by one that signs the user in
	assert.ok(creds)
	assert.equal(calls(cloud, 'auth/device/poll').length, 3) // pending, 503, success
	assert.deepEqual(savedCreds(channel), creds)
})

test('logout ends a login at each step: the call is dropped, and no code or creds follow', async (t) => {
	const { channel, cloud } = await setUpChannel(t)
	for (const route of ['device/begin', 'device/poll', 'daemon/token/create']) {
		cloud.fail({ route, hang: true })
		const { ui, codes } = fakeUI()
		const login = startDeviceLogin(channel, ui)
		await waitFor(`${route} to hang`, () => cloud.hung() === 1)
		await logout(channel)
		assert.equal(await login, undefined, route)
		await waitFor(`${route} to be dropped`, () => cloud.hung() === 0)
		assert.equal(codes.length, route === 'device/begin' ? 0 : 1, route)
		assert.equal(existsSync(sessionFilePath(channel)), false, route)
		assert.equal(pendingLogin(channel), undefined, route)
	}
})

test('a login stopped while it waits on the creds lock writes nothing', async (t) => {
	const { channel, cloud } = await setUpChannel(t)
	mkdirSync(dirname(sessionLockPath(channel)), { recursive: true })
	writeFileSync(sessionLockPath(channel), '') // another process holds the lock
	const login = startDeviceLogin(channel, fakeUI().ui)
	await waitFor('the daemon token', () => cloud.requests.some((r) => r.path.endsWith('/daemon/token/create')))
	await new Promise((resolve) => setTimeout(resolve, 300)) // its reply lands; the login now waits on the lock
	abortLogin(channel)
	rmSync(sessionLockPath(channel))
	assert.equal(await login, undefined)
	assert.equal(existsSync(sessionFilePath(channel)), false)
})

test('a user who is not a member of the team is refused, and nothing is saved', async (t) => {
	// Given an approved sign-in for a user with no active membership on this server
	const { channel, cloud } = await setUpChannel(t, false)

	// When the user logs in, then the login fails with the not-a-member message and mints no daemon token
	await assert.rejects(startDeviceLogin(channel, fakeUI().ui), /not a member of this server's team/)
	assert.equal(calls(cloud, 'auth/daemon/token/create').length, 0)
	assert.equal(existsSync(sessionFilePath(channel)), false)
	assert.equal(pendingLogin(channel), undefined)
})

test('logout ends the saved session at the API and deletes the creds', async (t) => {
	// Given a saved login whose session the API accepts
	const { channel, cloud } = await setUpChannel(t)
	const creds = await startDeviceLogin(channel, fakeUI().ui)
	assert.ok(creds)

	// When the user logs out
	await logout(channel)

	// Then the API ended that session, and the creds are gone
	assert.deepEqual(
		calls(cloud, 'auth/session/end').map((r) => r.status),
		[200],
	)
	assert.equal(cloud.state.sessions.has(creds.session), false)
	assert.equal(existsSync(sessionFilePath(channel)), false)
})

test('logout keeps the creds when the API cannot end the session, and deletes them once it answers', async (t) => {
	const { channel, cloud } = await setUpChannel(t)
	await startDeviceLogin(channel, fakeUI().ui)
	cloud.fail({ route: 'session/end', status: 503 })

	await assert.rejects(
		logout(channel),
		(err) =>
			err instanceof Error &&
			/The saved login is kept/.test(err.message) &&
			err.cause instanceof RpcError &&
			err.cause.status === 503,
	)
	assert.equal(existsSync(sessionFilePath(channel)), true)

	await logout(channel)
	assert.equal(existsSync(sessionFilePath(channel)), false)
})

test('a creds file an older build saved (version 1) reads as signed out, and logout just deletes it', async (t) => {
	// Given creds an older build saved, with access and refresh tokens instead of a session
	const { channel, cloud } = await setUpChannel(t)
	mkdirSync(dirname(sessionFilePath(channel)), { recursive: true })
	const olderCreds = {
		version: 1,
		channel,
		email: 'test@example.com',
		userId: 'user_1',
		orgId: randomUUID(),
		orgName: 'Acme',
		accessToken: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1c2VyXzEifQ.sig', // gitleaks:allow
		refreshToken: 'refresh_1',
		daemonToken: 'eyJhbGciOiJub25lIn0.eyJob3N0SWQiOiJoIn0.sig', // gitleaks:allow
		daemonHostId: randomUUID(),
	}
	writeFileSync(sessionFilePath(channel), JSON.stringify(olderCreds))

	// Then nothing reads them as a login, and no call goes out with their tokens
	assert.equal(await identity(channel), null)
	await assert.rejects(() => daemonToken(channel), LoginRequiredError)
	await assert.rejects(() => apiRpc(channel, 'auth/session/me', {}), LoginRequiredError)
	await logout(channel)
	assert.equal(existsSync(sessionFilePath(channel)), false)
	assert.deepEqual(cloud.requests, [])
})

test('remintDaemonToken mints a fresh daemon token and updates the creds file', async (t) => {
	const { channel, cloud } = await setUpChannel(t)
	const creds = await startDeviceLogin(channel, fakeUI().ui)
	assert.ok(creds)

	const newToken = await remintDaemonToken(channel)
	assert.notEqual(newToken, creds.daemonToken)
	assert.equal(savedCreds(channel).daemonToken, newToken)
	assert.deepEqual(
		calls(cloud, 'auth/daemon/token/create').map((r) => r.body),
		[{ hostId: creds.daemonHostId }, { hostId: creds.daemonHostId }],
	)
	assert.equal(await daemonToken(channel), newToken)
})

test('two remints at once agree on the token the first one saved', async (t) => {
	const { channel } = await setUpChannel(t)
	await startDeviceLogin(channel, fakeUI().ui)

	const [a, b] = await Promise.all([remintDaemonToken(channel), remintDaemonToken(channel)])
	assert.equal(a, b, 'the later remint takes the token the first one saved')
	assert.equal(await daemonToken(channel), a)
})

test('withDaemonToken re-mints once when the cloud refuses the token, then retries with the new one', async (t) => {
	const { channel } = await setUpChannel(t)
	await startDeviceLogin(channel, fakeUI().ui)
	const first = await daemonToken(channel)
	const seen: string[] = []
	const out = await withDaemonToken(channel, undefined, async (token) => {
		seen.push(token)
		if (seen.length === 1) throw new RpcError('unauthorized', 401, undefined)
		return 'ok'
	})
	assert.equal(out, 'ok')
	assert.equal(seen[0], first)
	assert.notEqual(seen[1], first)
	assert.equal(await daemonToken(channel), seen[1])
})

test('withDaemonToken passes a second refusal and other errors through', async (t) => {
	const { channel } = await setUpChannel(t)
	await startDeviceLogin(channel, fakeUI().ui)
	let calls = 0
	const refused = withDaemonToken(channel, undefined, async () => {
		calls++
		throw new RpcError('forbidden', 403, 'UNAUTHORIZED')
	})
	await assert.rejects(refused, (err) => err instanceof RpcError && err.status === 403)
	assert.equal(calls, 2)

	calls = 0
	const failed = withDaemonToken(channel, undefined, async () => {
		calls++
		throw new RpcError('boom', 503, undefined)
	})
	await assert.rejects(failed, (err) => err instanceof RpcError && err.status === 503)
	assert.equal(calls, 1, 'no re-mint for an error that is not about the token')
})

test('apiRpc sends the saved session, and a 401 to it is login required with no retry', async (t) => {
	const { channel, cloud } = await setUpChannel(t)
	const creds = await startDeviceLogin(channel, fakeUI().ui)
	assert.ok(creds)
	const me = await apiRpc<{ user: { email: string } }>(channel, 'auth/session/me', {})
	assert.equal(me.user.email, cloud.state.email)

	// Given the API has ended the session (signed out elsewhere)
	cloud.state.sessions.delete(creds.session)

	// Then the next call raises LoginRequiredError after one request
	const before = calls(cloud, 'auth/session/me').length
	await assert.rejects(() => apiRpc(channel, 'auth/session/me', {}), LoginRequiredError)
	assert.equal(calls(cloud, 'auth/session/me').length, before + 1)
})

test('getPat reads OPENLAYER_PAT once, then deletes it from process.env', (t) => {
	resetGlobalStash()
	t.after(resetGlobalStash)
	process.env.OPENLAYER_PAT = 'hl-pat-test-value'
	t.after(() => {
		delete process.env.OPENLAYER_PAT
	})

	assert.equal(getPat(), 'hl-pat-test-value')
	assert.equal(process.env.OPENLAYER_PAT, undefined)
	assert.equal(getPat(), 'hl-pat-test-value') // still cached, env var already gone
})

test('identity reports the PAT source without touching the creds file', async (t) => {
	resetGlobalStash()
	t.after(resetGlobalStash)
	const home = await mkdtemp(join(tmpdir(), 'claude-code-auth-'))
	withEnv(t, { OPENLAYER_HOME: home })
	process.env.OPENLAYER_PAT = 'hl-pat-test-value-2'
	t.after(() => {
		delete process.env.OPENLAYER_PAT
	})

	assert.deepEqual(await identity(CHANNEL), { channel: CHANNEL, source: 'pat' })
})

test('daemonToken, remintDaemonToken and apiRpc throw LoginRequiredError when there are no creds and no PAT', async (t) => {
	const { channel } = await setUpChannel(t)
	await assert.rejects(() => daemonToken(channel), LoginRequiredError)
	await assert.rejects(() => remintDaemonToken(channel), LoginRequiredError)
	await assert.rejects(() => apiRpc(channel, 'auth/session/me', {}), LoginRequiredError)
})

test('apiRpc in PAT mode raises LoginRequiredError, not a raw 401, when the API rejects the PAT', async (t) => {
	const { channel, cloud } = await setUpChannel(t)
	process.env.OPENLAYER_PAT = 'hl-pat-rejected'
	t.after(() => {
		delete process.env.OPENLAYER_PAT
	})
	cloud.state.pats.add('hl-pat-rejected')
	cloud.state.force401Once.add('hl-pat-rejected')

	await assert.rejects(
		() => apiRpc(channel, 'auth/daemon/token/create', { hostId: randomUUID() }),
		LoginRequiredError,
	)
})
