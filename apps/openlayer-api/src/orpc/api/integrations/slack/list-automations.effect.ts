import { slackNotificationAutomations } from '@openlayer/db/tables/slack-notification-automations'
import { Effect } from 'effect'

import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBaseForOrganizationAdmin } from '../../../effect-base'
import { mapSlackAutomation } from './automation-mapper'

export const listSlackAutomationsProcedure =
	effectOrpcBaseForOrganizationAdmin.integrations.slack.listAutomations.effect(function* ({ errors }) {
		const Postgres = yield* PostgresDb
		const rows = yield* Postgres.query(Postgres.client.select().from(slackNotificationAutomations)).pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({ PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors) }),
		)
		return { automations: rows.map(mapSlackAutomation) }
	})
