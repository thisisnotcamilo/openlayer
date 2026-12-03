import z from 'zod/v4'

import { contractBuilder } from '../../contract-builder'

const DaemonGetSettingsInputSchema = z.object({}).optional()

const DaemonGetSettingsOutputSchema = z.object({
	experimentalSubagentsEnabled: z.boolean(),
	claudeCodeEffectRuntimeEnabled: z.boolean(),
	haikuResearchSubagentsEnabled: z.boolean(),
	linearEnabled: z.boolean(),
	// Per-org commit and PR tracking opt-ins (Advanced Metrics rollout). The daemon collects only
	// when these are true.
	commitTrackingEnabled: z.boolean(),
	prTrackingEnabled: z.boolean(),
})

export const daemonGetSettingsContract = contractBuilder
	.input(DaemonGetSettingsInputSchema)
	.output(DaemonGetSettingsOutputSchema)
