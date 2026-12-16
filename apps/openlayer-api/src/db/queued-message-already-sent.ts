import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { queuedMessages } from '@openlayer/db/tables/queued-messages'
import { sql } from 'drizzle-orm'

/**
 * Matches a queued row whose id already exists as a conversation event. Before `sessions.v2.continue`
 * became idempotent, a same-id retry after an idle send left such a row pending beside the sent event,
 * and every drain of it failed on the events primary key, so drains mark it delivered instead.
 */
export const queuedMessageAlreadySentAsEvent = sql`exists (select 1 from ${conversationEvents} where ${conversationEvents.id} = ${queuedMessages.id})`
