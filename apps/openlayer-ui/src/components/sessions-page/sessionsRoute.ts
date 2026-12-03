import z from 'zod/v4'

/**
 * One URL serves both the desktop and mobile trees, so this schema is the union
 * of what either accepts; each tree narrows it to its own tabs.
 */
export const sessionsSearchSchema = z.object({
	task: z.string().optional(),
	// .catch keeps a saved link to a removed tab, like ?tab=context-shards, opening on Tasks.
	tab: z.enum(['tasks', 'sessions', 'drafts', 'shared-tasks']).optional().catch(undefined),
})

export type SessionsRouteTab = z.infer<typeof sessionsSearchSchema>['tab']
export type SessionsRouteTo = '/' | '/sessions'
