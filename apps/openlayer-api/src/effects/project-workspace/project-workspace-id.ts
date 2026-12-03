import { Crypto, Effect } from 'effect'

import { ProjectPersistenceUnavailable } from './errors'

export const generateProjectWorkspaceId = Effect.fn('project_workspace.generate_id')(function* () {
	const crypto = yield* Crypto.Crypto
	return yield* crypto.randomUUIDv7.pipe(
		Effect.tapError(Effect.logError),
		Effect.catchTag('PlatformError', () =>
			Effect.fail(new ProjectPersistenceUnavailable({ operation: 'generate_id' })),
		),
	)
})
