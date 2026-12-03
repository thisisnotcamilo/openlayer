import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { CREDENTIAL_REJECTED_EXIT_CODE, PERSISTENT_CREDENTIAL_REJECTION } from '@/lib/credential-rejection'
import type { ORPCClient } from '@/orpc/client'

/** What the API answers on the daemon plane when the credential ledger rejects the daemon credential. */
const UNAUTHORIZED_BODY = { defined: true, code: 'UNAUTHORIZED', status: 401, message: 'Unauthorized' }
const SETTINGS = {
	experimentalSubagentsEnabled: false,
	claudeCodeEffectRuntimeEnabled: false,
	haikuResearchSubagentsEnabled: false,
	linearEnabled: false,
	commitTrackingEnabled: false,
	prTrackingEnabled: false,
}

describe('daemon API client on rejected credentials', () => {
	let server: Server
	let apiOrigin = ''
	let answers: Array<'accept' | 'reject'> = []
	let shutdownSignals: ReturnType<typeof vi.spyOn>
	let processEvents: ReturnType<typeof vi.spyOn>

	beforeEach(async () => {
		// The rejection count and the exit code are process-wide, so each test gets a fresh daemon module graph.
		vi.resetModules()
		answers = []
		server = createServer((_request, response) => {
			const rejected = (answers.shift() ?? 'reject') === 'reject'
			response.writeHead(rejected ? 401 : 200, { 'content-type': 'application/json' })
			response.end(JSON.stringify(rejected ? UNAUTHORIZED_BODY : SETTINGS))
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		apiOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.UTC(2026, 10, 11))
		shutdownSignals = vi.spyOn(process, 'kill').mockImplementation(() => true)
		processEvents = vi.spyOn(console, 'error').mockImplementation(() => {})
	})

	afterEach(async () => {
		vi.restoreAllMocks()
		vi.useRealTimers()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	})

	// Inside the test, not the hook: the first load of the client's module graph can outlast the 10 s hook
	// timeout under the full unit suite, while the test has the configured test timeout.
	const loadDaemonModules = async () => ({
		orpcClient: await import('@/orpc/client'),
		shutdownExitCode: await import('@/lib/shutdown-exit-code'),
	})

	const request = async (client: ORPCClient, answer: 'accept' | 'reject') => {
		answers.push(answer)
		await client.settings.get({}).catch(() => undefined)
	}
	const waitBetweenRequests = () => vi.advanceTimersByTime(PERSISTENT_CREDENTIAL_REJECTION.durationMs / 2)

	test('keeps running through a short run of UNAUTHORIZED answers that a success interrupts', async () => {
		// Given a daemon whose credential is rejected twice, accepted, then rejected twice more
		const { orpcClient, shutdownExitCode } = await loadDaemonModules()
		const client = orpcClient.createDaemonORPCClient(apiOrigin, 'olh_identity.secret')
		for (const answer of ['reject', 'reject', 'accept', 'reject', 'reject'] as const) {
			await request(client, answer)
			waitBetweenRequests()
		}

		// Then it neither shuts down nor sets an exit code
		expect(shutdownSignals).not.toHaveBeenCalled()
		expect(shutdownExitCode.getShutdownExitCode()).toBe(0)
	})

	test('keeps running through a burst of UNAUTHORIZED answers shorter than the persistence window', async () => {
		// Given a daemon whose concurrent requests are all rejected at the same moment
		const { orpcClient } = await loadDaemonModules()
		const client = orpcClient.createDaemonORPCClient(apiOrigin, 'olh_identity.secret')
		await Promise.all(Array.from({ length: 5 }, () => request(client, 'reject')))

		// Then it does not shut down
		expect(shutdownSignals).not.toHaveBeenCalled()
	})

	test('shuts down once with the documented exit code when every answer is UNAUTHORIZED for the persistence window', async () => {
		// Given a daemon whose credential was revoked, so the API rejects every request
		const { orpcClient, shutdownExitCode } = await loadDaemonModules()
		const client = orpcClient.createDaemonORPCClient(apiOrigin, 'olh_identity.secret')
		for (let attempt = 0; attempt < PERSISTENT_CREDENTIAL_REJECTION.answers; attempt++) {
			await request(client, 'reject')
			waitBetweenRequests()
		}
		// When the graceful shutdown's own API call is rejected as well
		await request(client, 'reject')

		// Then it signals its own graceful shutdown exactly once, exits with 77, and tells the launcher why
		expect(CREDENTIAL_REJECTED_EXIT_CODE).toBe(77)
		expect(shutdownSignals.mock.calls).toEqual([[process.pid, 'SIGTERM']])
		expect(shutdownExitCode.getShutdownExitCode()).toBe(CREDENTIAL_REJECTED_EXIT_CODE)
		const events = processEvents.mock.calls.map(
			(call: ReadonlyArray<unknown>) => JSON.parse(String(call[0])) as Record<string, unknown>,
		)
		expect(events).toEqual([
			{ type: 'auth_failure', message: expect.stringContaining('Relaunch the daemon with a new launch token') },
		])
		expect(String(events[0]?.message)).toContain('revoked')
	})
})
