import { describe, expect, test, vi } from 'vitest'

import { ShutdownCoordinator } from '@/agents/claudecode/shutdown'
import type { DaemonServices } from '@/agents/claudecode/types'
import { runSession, type SessionForExecution } from '@/agents/shared/run-session'

import { createMockDaemonServices } from '../../../helpers/create-mock-daemon-services'

const session = { id: 'session-1' } as SessionForExecution

function servicesWithHangingRepositoryCapture(): DaemonServices {
	return createMockDaemonServices({
		shutdown: new ShutdownCoordinator({ timeoutMs: 5_000 }),
		orpc: { sessions: { update: vi.fn(async () => undefined) } } as unknown as DaemonServices['orpc'],
		repositoryObserver: { observeSession: () => new Promise<void>(() => {}), stop: () => {} },
	})
}

describe('runSession shutdown coordination', () => {
	test('a finished session does not hold daemon shutdown while post-run capture is pending', async () => {
		// Given a session that completes while its post-run repository capture never settles
		const services = servicesWithHangingRepositoryCapture()

		// When the run returns and the daemon shuts down
		await runSession({ session, services, execute: async () => {} })
		await services.shutdown.shutdownAllSessions()

		// Then shutdown finishes well before its 5s session timeout
		expect(services.shutdown.isDaemonShuttingDown()).toBe(true)
	}, 1_000)

	test('a failed session releases daemon shutdown and records the failure', async () => {
		// Given a session whose executor throws
		const services = servicesWithHangingRepositoryCapture()

		// When the run rejects and the daemon shuts down
		await expect(
			runSession({
				session,
				services,
				execute: async () => {
					throw new Error('agent crashed')
				},
			}),
		).rejects.toThrow('agent crashed')
		await services.shutdown.shutdownAllSessions()

		// Then the session is marked failed and shutdown does not wait on it
		expect(services.orpc.sessions.update).toHaveBeenCalledWith({
			sessionId: 'session-1',
			status: 'failed',
			errorMessage: 'agent crashed',
		})
	}, 1_000)
})
