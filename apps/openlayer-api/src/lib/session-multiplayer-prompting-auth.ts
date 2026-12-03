import { type Access, loadSessionAccess } from '@openlayer/db/authz'
import type { PgDatabase } from 'drizzle-orm/pg-core'
import type { PostgresJsQueryResultHKT } from 'drizzle-orm/postgres-js'
import { Data, Effect } from 'effect'

import type { PostgresTransaction } from '../effects/services/postgres/postgres-db.service'

export class SessionDoesNotExistError extends Data.TaggedError('SessionDoesNotExistError')<{
	sessionId: string
}> {}

export interface SessionAccessRequestInput {
	sessionId: string
	actorUserId: string
}

export async function getSessionAccessControlLevelForClassicProcedure(
	db: PgDatabase<PostgresJsQueryResultHKT>,
	input: SessionAccessRequestInput,
	nowMillis: number,
): Promise<Access> {
	const loaded = await loadSessionAccess(db, input.sessionId, input.actorUserId, nowMillis)
	if (!loaded) throw new SessionDoesNotExistError({ sessionId: input.sessionId })
	return loaded.access
}

interface SessionPromptingAccess {
	accessLevel: Access
	multiplayerPromptingActive: boolean
}

export const getSessionPromptingAccess = Effect.fn('session_multiplayer_prompting_auth.get_prompting_access')(
	function* (transaction: PostgresTransaction, input: SessionAccessRequestInput, nowMillis: number) {
		const loaded = yield* transaction.run(() =>
			loadSessionAccess(transaction.client, input.sessionId, input.actorUserId, nowMillis),
		)
		if (!loaded) return yield* Effect.fail(new SessionDoesNotExistError({ sessionId: input.sessionId }))
		return {
			accessLevel: loaded.access,
			multiplayerPromptingActive: loaded.multiplayerPromptingActive,
		} satisfies SessionPromptingAccess
	},
)

export const getSessionAccessControlLevel = Effect.fn('session_multiplayer_prompting_auth.get_access_control_level')(
	function* (transaction: PostgresTransaction, input: SessionAccessRequestInput, nowMillis: number) {
		const { accessLevel } = yield* getSessionPromptingAccess(transaction, input, nowMillis)
		return accessLevel
	},
)
