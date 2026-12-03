import { sessionHostSelectSchema } from '@openlayer/db/tables/online-hosts'

import { contractBuilder } from '../../../contract-builder'
import { createSyncOutputSchema, SyncInputSchema } from '../shared-schemas'

export const syncV2SessionHostsContract = contractBuilder
	.input(SyncInputSchema)
	.output(createSyncOutputSchema(sessionHostSelectSchema))
