import { sql } from 'drizzle-orm'
import { bigint, boolean, check, pgTable, text } from 'drizzle-orm/pg-core'
import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod'
import z from 'zod/v4'

export const DefaultTaskShareLevelSchema = z.enum(['read', 'edit'])
export type DefaultTaskShareLevel = z.infer<typeof DefaultTaskShareLevelSchema>

export const organizationSettings = pgTable(
	'organization_settings',
	{
		// The server is one team, so this table holds exactly one row; a migration inserts it.
		id: boolean().primaryKey().default(true),

		default_task_share_level: text('default_task_share_level')
			.notNull()
			.$type<DefaultTaskShareLevel>()
			.default('read'),
		experimental_subagents_enabled: boolean('experimental_subagents_enabled').notNull().default(true),
		haiku_research_subagents_enabled: boolean('haiku_research_subagents_enabled').notNull().default(true),
		linear_integration_enabled: boolean('linear_integration_enabled').notNull().default(false),
		slack_integration_enabled: boolean('slack_integration_enabled').notNull().default(false),
		github_integration_enabled: boolean('github_integration_enabled').notNull().default(false),
		multiplayer_prompting_enabled: boolean('multiplayer_prompting_enabled').notNull().default(true),
		enable_creating_publicly_shareable_links: boolean('enable_creating_publicly_shareable_links')
			.notNull()
			.default(true),

		// Advanced Metrics COLLECTION, read by the daemon via daemon.settings.get. What an org
		// decides for itself is collection and, below, the audience.
		//
		// Collection also reads the per-user `user_settings.metrics_advanced_enabled`, which
		// defaults TRUE, so turning one of these on collects for every member until an admin
		// excludes one via auth.admin.users.setMetricsAdvancedEnabled.
		//
		// `pr_tracking_enabled` is org-wide: the per-user exclusion above does not apply to it.
		// Turning it on needs a GitHub App installation that reaches at least one repository.
		commit_tracking_enabled: boolean('commit_tracking_enabled').notNull().default(false),
		pr_tracking_enabled: boolean('pr_tracking_enabled').notNull().default(false),

		// Advanced Metrics AUDIENCE: who inside the org reaches the page. The page names individual
		// members and what they cost, so the default keeps it with the admins.
		advanced_metrics_visible_to_all_members: boolean('advanced_metrics_visible_to_all_members')
			.notNull()
			.default(false),

		created_at: bigint('created_at', { mode: 'bigint' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => BigInt(Date.now())),
		updated_at: bigint('updated_at', { mode: 'bigint' })
			.notNull()
			.default(sql`(extract(epoch from now()) * 1000)::bigint`)
			.$defaultFn(() => BigInt(Date.now()))
			.$onUpdateFn(() => BigInt(Date.now())),
	},
	(table) => [
		check('organization_settings_singleton_check', sql`${table.id}`),
		check(
			'organization_settings_default_task_share_level_check',
			sql`${table.default_task_share_level} IN ('read', 'edit')`,
		),
	],
)

export const organizationSettingsSelectSchema = createSelectSchema(organizationSettings, {
	default_task_share_level: DefaultTaskShareLevelSchema,
})
export const organizationSettingsInsertSchema = createInsertSchema(organizationSettings, {
	default_task_share_level: DefaultTaskShareLevelSchema.optional(),
})
export const organizationSettingsUpdateSchema = createUpdateSchema(organizationSettings, {
	default_task_share_level: DefaultTaskShareLevelSchema.optional(),
})
export type OrganizationSettings = typeof organizationSettings.$inferSelect
export type NewOrganizationSettings = typeof organizationSettings.$inferInsert
