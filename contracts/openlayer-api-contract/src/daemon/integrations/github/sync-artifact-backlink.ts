import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const SyncGitHubArtifactBacklinkInputSchema = z.object({
	taskId: z.uuid(),
})

const SyncGitHubArtifactBacklinkOutputSchema = z.object({
	synced: z.boolean(),
})

export const syncGitHubArtifactBacklinkContract = contractBuilder
	.input(SyncGitHubArtifactBacklinkInputSchema)
	.output(SyncGitHubArtifactBacklinkOutputSchema)
