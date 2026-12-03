import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createTasksCollection } from '@/collections/electric/tasks'
import { getShutdownExitCode, setShutdownExitCode } from '@/lib/shutdown-exit-code'

/** Each sync request advances the clock by half the 30 second persistence window. */
const CLOCK_STEP_PER_REQUEST_MS = 15_000

describe('daemon sync on a rejected credential', () => {
	let server: Server
	let syncOrigin = ''
	let shutdownSignals: ReturnType<typeof vi.spyOn>
	let processEvents: ReturnType<typeof vi.spyOn>

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(Date.UTC(2026, 10, 11))
		server = createServer((_request, response) => {
			vi.advanceTimersByTime(CLOCK_STEP_PER_REQUEST_MS)
			response.writeHead(401, { 'content-type': 'application/json' })
			response.end(JSON.stringify({ message: 'Unauthorized' }))
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		syncOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
		shutdownSignals = vi.spyOn(process, 'kill').mockImplementation(() => true)
		processEvents = vi.spyOn(console, 'error').mockImplementation(() => {})
	})

	afterEach(async () => {
		vi.restoreAllMocks()
		vi.useRealTimers()
		setShutdownExitCode(0)
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	})

	test('shuts down with exit code 77 when the sync proxy rejects the credential for the persistence window', async () => {
		// Given a daemon starting up whose credential the sync proxy rejects on every request
		const tasks = createTasksCollection(syncOrigin, 'olh_identity.secret')

		try {
			// When the tasks shape keeps retrying through 30 seconds of 401 answers
			await vi.waitFor(() => expect(shutdownSignals).toHaveBeenCalled(), { timeout: 20_000, interval: 100 })
		} finally {
			await tasks.cleanup()
		}

		// Then it signals its own graceful shutdown once, exits with 77, and tells the launcher why
		expect(shutdownSignals.mock.calls).toEqual([[process.pid, 'SIGTERM']])
		expect(getShutdownExitCode()).toBe(77)
		const events = processEvents.mock.calls.map(
			(call: ReadonlyArray<unknown>) => JSON.parse(String(call[0])) as Record<string, unknown>,
		)
		expect(events).toEqual([
			{ type: 'auth_failure', message: expect.stringContaining('Relaunch the daemon with a new launch token') },
		])
	})
})
