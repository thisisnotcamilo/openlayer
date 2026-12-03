import { expect, test } from 'vitest'

import { startManagedDaemon } from '@/start'

test('a daemon handed a credential that still names an organization asks the person to sign in again', async () => {
	// Given a credential an earlier release minted, whose identity segment still carries organizationId
	const segment = Buffer.from(
		JSON.stringify({ userId: 'user-1', organizationId: 'organization-1', hostId: 'host-1' }),
	).toString('base64url')

	// When the daemon starts with it
	const start = startManagedDaemon({
		token: `olh_${segment}.secret`,
		apiOrigin: 'https://api.openlayer.test',
		syncOrigin: 'https://sync.openlayer.test',
		stage: 'local',
		generationId: null,
		expectedIdentity: null,
		distribution: 'cli',
	})

	// Then it refuses before contacting the server, and says to run the login command
	await expect(start).rejects.toThrow(/no readable identity.*Run `openlayer login` to sign in again/)
})
