import { afterEach, expect, test, vi } from 'vitest'

import { logger } from '../src/lib/logger'
import { canDaemonWriteSession, type DbClient } from '../src/lib/queries'

afterEach(() => {
	vi.restoreAllMocks()
})

test('denies a daemon stream write and logs it when the session query fails', async () => {
	// Given a database whose session query throws
	const failure = new Error('connection refused')
	const db = {
		select: () => {
			throw failure
		},
	} as unknown as DbClient
	const logError = vi.spyOn(logger, 'error').mockImplementation(() => {})

	// When the proxy checks whether the daemon runs the session
	const allowed = await canDaemonWriteSession(db, 'session-1', { userId: 'user-1', hostId: 'host-1' })

	// Then it fails closed and names the session and user in the log
	expect(allowed).toBe(false)
	expect(logError).toHaveBeenCalledWith('Unable to query session session-1 for user user-1', failure)
})
