import { slackNotificationAutomations } from '@openlayer/db/tables/slack-notification-automations'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { mapSlackAutomation } from './automation-mapper'

export const updateSlackAutomationProcedure =
	effectOrpcBaseForOrganizationAdmin.integrations.slack.updateAutomation.effect(function* ({ input, errors }) {
		const Postgres = yield* PostgresDb
		const updates: Partial<typeof slackNotificationAutomations.$inferInsert> = {
			updated_at: BigInt(Date.now()),
		}
		if (input.name !== undefined) updates.name = input.name
		if (input.channelId !== undefined) updates.channel_id = input.channelId
		if (input.channelName !== undefined) updates.channel_name = input.channelName
		if (input.channelIsPrivate !== undefined) updates.channel_is_private = input.channelIsPrivate
		if (input.eventTypes !== undefined) updates.event_types = input.eventTypes
		if (input.ownerUserIds !== undefined) updates.owner_user_ids = input.ownerUserIds
		if (input.enabled !== undefined) updates.enabled = input.enabled
		const [row] = yield* Postgres.query(
			Postgres.client
				.update(slackNotificationAutomations)
				.set(updates)
				.where(eq(slackNotificationAutomations.id, input.id))
				.returning(),
		).pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({ PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors) }),
		)
		if (!row) return yield* Effect.fail(errors.NOT_FOUND())
		yield* Effect.logInfo('Slack automation updated').pipe(Effect.annotateLogs({ automationId: row.id }))
		return mapSlackAutomation(row)
	})
