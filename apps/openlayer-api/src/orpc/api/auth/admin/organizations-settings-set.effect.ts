import { artifacts } from '@openlayer/db/tables/artifacts'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { eq } from 'drizzle-orm'
import { Clock, Effect } from 'effect'

import { hasActiveInstalledRepository } from '../../../../effects/services/github/github.persistence'
import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { logger } from '../../../../logger'
import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'

export const setOrgSettingsEffectProcedure =
	effectOrpcBaseForOrganizationAdmin.auth.admin.organizations.settings.set.effect(function* ({ input, errors }) {
		const postgres = yield* PostgresDb
		const updatedAt = BigInt(yield* Clock.currentTimeMillis)

		const updateSet: Partial<typeof organizationSettings.$inferInsert> = { updated_at: updatedAt }
		if (input.experimentalSubagentsEnabled !== undefined) {
			updateSet.experimental_subagents_enabled = input.experimentalSubagentsEnabled
		}
		if (input.haikuResearchSubagentsEnabled !== undefined) {
			updateSet.haiku_research_subagents_enabled = input.haikuResearchSubagentsEnabled
		}
		if (input.linearIntegrationEnabled !== undefined) {
			updateSet.linear_integration_enabled = input.linearIntegrationEnabled
		}
		if (input.slackIntegrationEnabled !== undefined) {
			updateSet.slack_integration_enabled = input.slackIntegrationEnabled
		}
		if (input.githubIntegrationEnabled !== undefined) {
			updateSet.github_integration_enabled = input.githubIntegrationEnabled
		}
		if (input.multiplayerPromptingEnabled !== undefined) {
			updateSet.multiplayer_prompting_enabled = input.multiplayerPromptingEnabled
		}
		if (input.defaultTaskShareLevel !== undefined) {
			updateSet.default_task_share_level = input.defaultTaskShareLevel
		}
		if (input.enableCreatingPubliclyShareableLinks !== undefined) {
			updateSet.enable_creating_publicly_shareable_links = input.enableCreatingPubliclyShareableLinks
		}
		if (input.commitTrackingEnabled !== undefined) {
			updateSet.commit_tracking_enabled = input.commitTrackingEnabled
		}
		// Pull requests also need a place to read them from: the server discovers them through the
		// GitHub App, so a server with no installation would turn on a switch that collects nothing.
		if (input.prTrackingEnabled === true) {
			const installed = yield* hasActiveInstalledRepository().pipe(
				Effect.catchTag('GitHubIntegrationUnavailableError', () => Effect.fail(errors.SERVICE_UNAVAILABLE())),
			)
			if (!installed) {
				return yield* Effect.fail(
					errors.GITHUB_INSTALLATION_REQUIRED({
						data: {
							message:
								'Install the openlayer GitHub App on at least one repository to track pull requests.',
						},
					}),
				)
			}
		}
		if (input.prTrackingEnabled !== undefined) {
			updateSet.pr_tracking_enabled = input.prTrackingEnabled
		}
		// A pull request is credited to a session through the commits it stamped, so pull request
		// tracking collects nothing without commit tracking and follows it off.
		if (input.commitTrackingEnabled === false) {
			updateSet.pr_tracking_enabled = false
		}
		if (input.advancedMetricsVisibleToAllMembers !== undefined) {
			updateSet.advanced_metrics_visible_to_all_members = input.advancedMetricsVisibleToAllMembers
		}

		return yield* postgres
			.transaction((transaction) =>
				Effect.gen(function* () {
					// Serializes with sharing.artifact.update (FOR SHARE on the same row), so a share
					// in flight either sees public links off or is revoked below.
					const [existing] = yield* transaction.query(
						transaction.client.select().from(organizationSettings).for('no key update'),
					)
					if (!existing) return yield* Effect.fail(errors.INTERNAL_SERVER_ERROR())

					const commitTrackingOn = input.commitTrackingEnabled ?? existing.commit_tracking_enabled
					if (input.prTrackingEnabled === true && !commitTrackingOn) {
						return yield* Effect.fail(
							errors.COMMIT_TRACKING_REQUIRED({
								data: { message: 'Turn on commit tracking to track pull requests.' },
							}),
						)
					}

					const [row] = yield* transaction.query(
						transaction.client.update(organizationSettings).set(updateSet).returning(),
					)
					if (!row) return yield* Effect.fail(errors.INTERNAL_SERVER_ERROR())

					if (
						input.enableCreatingPubliclyShareableLinks === false &&
						existing.enable_creating_publicly_shareable_links
					) {
						yield* transaction.query(
							transaction.client
								.update(artifacts)
								.set({ share_enabled: false, public_permission: 'off' })
								.where(eq(artifacts.share_enabled, true)),
						)
					}

					return {
						experimentalSubagentsEnabled: row.experimental_subagents_enabled,
						haikuResearchSubagentsEnabled: row.haiku_research_subagents_enabled,
						linearIntegrationEnabled: row.linear_integration_enabled,
						slackIntegrationEnabled: row.slack_integration_enabled,
						githubIntegrationEnabled: row.github_integration_enabled,
						multiplayerPromptingEnabled: row.multiplayer_prompting_enabled,
						defaultTaskShareLevel: row.default_task_share_level,
						enableCreatingPubliclyShareableLinks: row.enable_creating_publicly_shareable_links,
						commitTrackingEnabled: row.commit_tracking_enabled,
						prTrackingEnabled: row.pr_tracking_enabled,
						advancedMetricsVisibleToAllMembers: row.advanced_metrics_visible_to_all_members,
					}
				}),
			)
			.pipe(
				Effect.tap(() => Effect.logInfo('Organization settings updated')),
				Effect.tapError((error) => Effect.logError('Organization settings update failed', error)),
				Effect.catchTags({
					PostgresDbQueryError: (error) =>
						Effect.sync(() =>
							logger.error(error, { operation: 'auth.admin.organizations.settings.set' }),
						).pipe(Effect.andThen(mapPostgresErrorToResponse(error, errors))),
					PostgresDbTransactionError: (error) =>
						Effect.sync(() =>
							logger.error(error, { operation: 'auth.admin.organizations.settings.set' }),
						).pipe(Effect.andThen(mapPostgresErrorToResponse(error, errors))),
				}),
			)
	})
