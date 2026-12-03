import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { API_URL, createFakeApi, type FakeApi } from '../../../packages/auth-client/test/fake-api'
import { sessionStore, signedInApiClient } from '../src/auth'
import { loginCommand } from '../src/commands/login'
import { logoutCommand } from '../src/commands/logout'

const envConfig = {
	apiOrigin: API_URL,
	syncOrigin: 'https://sync.openlayer.test',
	appOrigin: 'https://app.openlayer.test',
}

let api: FakeApi
let root: string
let home: string
let printed: string[]
let previousOpenlayerHome: string | undefined

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'cli-login-'))
	home = join(root, 'openlayer')
	previousOpenlayerHome = process.env.OPENLAYER_HOME
	process.env.OPENLAYER_HOME = home
	api = createFakeApi()
	vi.stubGlobal('fetch', api.fetch)
	printed = []
	const capture = (...parts: unknown[]) => {
		printed.push(parts.join(' '))
	}
	vi.spyOn(console, 'log').mockImplementation(capture)
	vi.spyOn(console, 'error').mockImplementation(capture)
})

afterEach(async () => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	if (previousOpenlayerHome === undefined) delete process.env.OPENLAYER_HOME
	else process.env.OPENLAYER_HOME = previousOpenlayerHome
	await rm(root, { recursive: true, force: true })
})

const modeOf = async (path: string) => (await stat(path)).mode & 0o777
const sessionFile = () => join(home, 'session-prod.json')

/** Runs the device poll once the CLI shows the code: it reads the saved login on real I/O first. */
async function approveWhenShown(exitCode: Promise<number>): Promise<number> {
	while (!printed.some((line) => line.includes('Waiting for approval'))) {
		await new Promise((resolve) => setImmediate(resolve))
	}
	await vi.runAllTimersAsync()
	return exitCode
}

async function signedIn(): Promise<string> {
	const session = api.issueSession()
	await sessionStore('prod').write({ session })
	return session
}

describe('openlayer login', () => {
	it('shows the device URL and saves the session 0600 in a 0700 directory', async () => {
		// Given a credentials directory another writer left readable to others, and an approval on the first poll
		await mkdir(home, { mode: 0o755 })
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
		api.devicePolls = [{ status: 'complete' }]

		// When the user logs in
		const exitCode = await approveWhenShown(loginCommand('prod', envConfig))

		// Then the URL and code are shown, and the saved session is the API's, readable only by its owner
		expect(exitCode).toBe(0)
		expect(printed.join('\n')).toContain('https://idp.openlayer.test/ui/v2/login/device?user_code=WXYZ-1234')
		expect(printed.join('\n')).toContain('WXYZ-1234')
		expect(await modeOf(home)).toBe(0o700)
		expect(await modeOf(sessionFile())).toBe(0o600)
		expect(JSON.parse(await readFile(sessionFile(), 'utf8'))).toEqual({
			session: expect.stringMatching(/^ols_/),
		})
	})

	it('fails without saving anything when the API refuses the device code', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
		api.devicePolls = [{ status: 'rejected', reason: 'access_denied' }]

		const exitCode = await approveWhenShown(loginCommand('prod', envConfig))

		expect(exitCode).toBe(1)
		expect(printed.join('\n')).toContain('Login failed: the sign-in was denied in the browser.')
		expect(existsSync(sessionFile())).toBe(false)
	})

	it('says to ask an admin when the account is not a member of the team', async () => {
		// Given an approved sign-in for an account with no active membership on this server
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
		api.devicePolls = [{ status: 'rejected', reason: 'not_a_member' }]

		// When the user logs in
		const exitCode = await approveWhenShown(loginCommand('prod', envConfig))

		// Then login fails, says why and who to ask, and saves nothing
		expect(exitCode).toBe(1)
		expect(printed.join('\n')).toContain(
			"Login failed: this account is not a member of this server's team. Ask an admin of this instance to invite you.",
		)
		expect(existsSync(sessionFile())).toBe(false)
	})
})

describe('calls with the saved login', () => {
	it('send the session as the bearer', async () => {
		await signedIn()
		const client = await signedInApiClient('prod', API_URL)
		await expect(client.auth.session.me()).resolves.toMatchObject({ role: 'admin' })
	})

	it('clear a session the API answers 401 to, and say to log in again', async () => {
		// Given a saved session the API has since revoked
		api.revoke(await signedIn())

		// When a command calls the API with it
		const client = await signedInApiClient('prod', API_URL)
		const call = client.auth.session.me()

		// Then the error says the user is signed out and how to sign in, and the file is gone
		await expect(call).rejects.toThrow(/signed out.*Run `openlayer login`/)
		expect(existsSync(sessionFile())).toBe(false)
	})

	it('are refused before any request when nobody is logged in', async () => {
		await expect(signedInApiClient('local', API_URL)).rejects.toThrow(
			'Not logged in. Run `openlayer --local login` first.',
		)
		expect(api.calls).toEqual([])
	})
})

describe('openlayer logout', () => {
	it('ends the session at the API, clears the file and says daemons from this login stop', async () => {
		// Given a saved session the API accepts
		const session = await signedIn()

		// When the user logs out
		const exitCode = await logoutCommand('prod', envConfig)

		// Then the API ended the session, so it no longer works, and the saved login is gone
		expect(exitCode).toBe(0)
		expect(api.calls).toContain('/rpc/api/v1/auth/session/end')
		const replay = await api.fetch(`${API_URL}/rpc/api/v1/auth/session/me`, {
			method: 'POST',
			headers: { authorization: `Bearer ${session}` },
		})
		expect(replay.status).toBe(401)
		expect(existsSync(sessionFile())).toBe(false)
		expect(printed.join('\n')).toMatch(/Daemons launched from this login stop within about a minute/)
	})

	it('keeps the saved login and says why when the API cannot be reached', async () => {
		// Given a saved session, and an API the CLI cannot reach
		await signedIn()
		vi.stubGlobal('fetch', async () => {
			throw new TypeError('fetch failed')
		})

		// When the user logs out
		const exitCode = await logoutCommand('prod', envConfig)

		// Then logout fails, the saved login stays for the next try, and the message says why it stays
		expect(exitCode).toBe(1)
		expect(existsSync(sessionFile())).toBe(true)
		expect(printed.join('\n')).toMatch(
			/The saved login is kept.*Deleting it now would leave the session and the daemons launched from it running/,
		)
	})
})
