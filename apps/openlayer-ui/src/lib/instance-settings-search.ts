import z from 'zod/v4'

export const instanceSettingsSearchSchema = z.object({
	slack_error: z.string().optional(),
	github: z.enum(['connected', 'unclaimed']).optional(),
	github_error: z.enum(['invalid_link', 'unavailable']).optional(),
})

type InstanceSettingsSearch = z.infer<typeof instanceSettingsSearchSchema>
export type GitHubCallbackResult = NonNullable<
	InstanceSettingsSearch['github'] | InstanceSettingsSearch['github_error']
>
