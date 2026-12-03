import { DefaultTaskShareLevelSchema } from '@openlayer/db/tables/organization-settings'
import z from 'zod/v4'

import { contractBuilder } from '../../../contract-builder'

const GetOrgSettingsInputSchema = z.object({}).optional()

const GetOrgSettingsOutputSchema = z.object({
	experimentalSubagentsEnabled: z.boolean(),
	haikuResearchSubagentsEnabled: z.boolean(),
	linearIntegrationEnabled: z.boolean(),
	slackIntegrationEnabled: z.boolean(),
	githubIntegrationEnabled: z.boolean(),
	multiplayerPromptingEnabled: z.boolean(),
	defaultTaskShareLevel: DefaultTaskShareLevelSchema,
	enableCreatingPubliclyShareableLinks: z.boolean(),
	commitTrackingEnabled: z.boolean(),
	prTrackingEnabled: z.boolean(),
	advancedMetricsVisibleToAllMembers: z.boolean(),
})

export const getOrgSettingsContract = contractBuilder
	.input(GetOrgSettingsInputSchema)
	.output(GetOrgSettingsOutputSchema)
