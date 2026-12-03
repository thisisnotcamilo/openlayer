import { slackNotificationAutomations } from '@openlayer/db/tables/slack-notification-automations'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'

export const deleteSlackAutomationProcedure =
	effectOrpcBaseForOrganizationAdmin.integrations.slack.deleteAutomation.effect(function* ({ input, errors }) {
		const Postgres = yield* PostgresDb
		yield* Postgres.query(
			Postgres.client.delete(slackNotificationAutomations).where(eq(slackNotificationAutomations.id, input.id)),
		).pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({ PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors) }),
		)
		yield* Effect.logInfo('Slack automation deleted').pipe(Effect.annotateLogs({ automationId: input.id }))
		return { success: true }
	})
