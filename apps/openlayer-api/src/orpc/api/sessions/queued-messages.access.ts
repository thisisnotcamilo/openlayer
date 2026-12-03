import { Access, hasAccess } from '@openlayer/db/authz'
import { Effect } from 'effect'

import type { PostgresTransaction } from '../../../effects/services/postgres/postgres-db.service'
import {
	getSessionAccessControlLevel,
	type SessionAccessRequestInput,
} from '../../../lib/session-multiplayer-prompting-auth'
import { ORPCForbiddenError, ORPCNotFoundError } from '../../effect-errors'

/**
 * Managing the queue is prompt-level, like interrupt: the session creator or any active Multiplayer
 * Prompting collaborator may do it. Read-only access is a 403; no access stays a 404 to hide the session.
 */
export const requirePromptQueueAccess = Effect.fn('queued_messages.require_prompt_queue_access')(function* (
	transaction: PostgresTransaction,
	input: SessionAccessRequestInput,
	nowMillis: number,
) {
	const accessLevel = yield* getSessionAccessControlLevel(transaction, input, nowMillis)
	if (accessLevel === Access.none) return yield* new ORPCNotFoundError()
	if (!hasAccess(accessLevel, Access.prompt)) return yield* new ORPCForbiddenError()
})
