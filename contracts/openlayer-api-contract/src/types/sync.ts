import z from 'zod/v4'

/**
 * Shared schema for organization settings returned in user settings responses.
 * Used by settings-get and settings-update contracts.
 */
export const OrgSettingsResponseSchema = z.object({
	experimentalSubagentsEnabled: z.boolean(),
	linearIntegrationEnabled: z.boolean(),
	multiplayerPromptingEnabled: z.boolean(),
})
