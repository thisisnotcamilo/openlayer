import 'zod/compile'
import { DaemonIdentity } from '@openlayer/schemas/effect/daemon/identity'
import { encodeDaemonProcessEvent } from '@openlayer/schemas/effect/daemon/process-event'
import { DaemonStage } from '@openlayer/schemas/effect/daemon/stage'
import * as Schema from 'effect/Schema'

import { readLaunchCredential } from './lib/launch-credential'
import { API_ORIGIN, SYNC_ORIGIN } from './lib/macros'
import { logger } from './logger'
import { startManagedDaemon } from './start'

async function main() {
	// The launcher names the server. A daemon with no origins must not guess one.
	const apiOrigin = API_ORIGIN
	const syncOrigin = SYNC_ORIGIN
	if (!apiOrigin || !syncOrigin) {
		throw new Error('No server origins were provided. Set OPENLAYER_API_ORIGIN and OPENLAYER_SYNC_ORIGIN.')
	}

	const expectedIdentityEnvironmentValue = process.env.OPENLAYER_DAEMON_EXPECTED_IDENTITY
	const expectedIdentity =
		expectedIdentityEnvironmentValue === undefined
			? null
			: Schema.decodeUnknownSync(DaemonIdentity)(JSON.parse(expectedIdentityEnvironmentValue))
	const result = await startManagedDaemon({
		token: await readLaunchCredential('DAEMON_IDENTITY'),
		apiOrigin,
		syncOrigin,
		stage: Schema.decodeUnknownSync(DaemonStage)(process.env.OPENLAYER_DAEMON_CHANNEL ?? 'local'),
		generationId: process.env.OPENLAYER_DAEMON_GENERATION_ID ?? null,
		expectedIdentity,
	})
	console.log(encodeDaemonProcessEvent(result))
	if (result.type === 'daemon_already_running') process.exit(0)
}

main().catch(async (error) => {
	// Also write to stderr synchronously: the file logger may not flush before
	// process.exit, so early startup failures would otherwise crash with zero
	// output anywhere, making them very hard to diagnose.
	console.error('Failed to start daemon:', error)
	logger.error(error, 'Failed to start daemon')
	process.exit(1)
})
