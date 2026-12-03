import { createStateSchema, createStreamDB } from '@durable-streams/state/db'
import { DURABLE_STREAM_READ_BACKOFF_OPTIONS, STREAM_CONFIG } from '@openlayer/streams/config'
import {
	CheckRowStandardSchema,
	PR_STATUS_CHECK_TYPE,
	PR_STATUS_META_TYPE,
	PullRequestRowStandardSchema,
} from '@openlayer/streams/pr-status'

import { SYNC_ORIGIN } from '@/collections/config'

const prStatusStateSchema = createStateSchema({
	pullRequest: {
		schema: PullRequestRowStandardSchema,
		type: PR_STATUS_META_TYPE,
		primaryKey: 'id',
	},
	checks: {
		schema: CheckRowStandardSchema,
		type: PR_STATUS_CHECK_TYPE,
		primaryKey: 'id',
	},
})

type PrStatusStateSchema = typeof prStatusStateSchema
export type PrStatusStreamDB = ReturnType<typeof createStreamDB<PrStatusStateSchema>>

export function createPrStatusStreamDB(input: { streamPath: string; authorizedFetch: typeof fetch }): PrStatusStreamDB {
	return createStreamDB({
		streamOptions: {
			url: `${SYNC_ORIGIN}/v2/streams${input.streamPath}`,
			contentType: STREAM_CONFIG.contentType,
			fetch: input.authorizedFetch,
			backoffOptions: DURABLE_STREAM_READ_BACKOFF_OPTIONS,
		},
		live: 'sse',
		state: prStatusStateSchema,
	})
}
