import { userSettings } from '@openlayer/db/tables/user-settings'
import { Identity } from '@openlayer/identity'
import { Effect } from 'effect'

import { logger } from '../../../../logger'
import { apiBaseForOrganizationAdmin } from '../../../base'

export const setAdminUserMetricsAdvancedProcedure =
	apiBaseForOrganizationAdmin.auth.admin.users.setMetricsAdvancedEnabled.handler(
		async ({ context, input, errors }) => {
			const {
				services: { db, effectRuntime },
			} = context

			// Only members of the caller's org can be targeted — otherwise an admin could
			// seed settings rows for arbitrary user ids.
			const member = await effectRuntime.runPromise(
				Effect.gen(function* () {
					const identity = yield* Identity
					return yield* identity.directory.getMember({
						userId: input.userId,
					})
				}),
			)
			if (!member || member.status === 'invited') {
				throw errors.USER_NOT_FOUND({ data: { message: 'User not found in organization' } })
			}

			const [row] = await db
				.insert(userSettings)
				.values({
					user_id: input.userId,
					metrics_advanced_enabled: input.enabled,
				})
				.onConflictDoUpdate({
					target: [userSettings.user_id],
					set: { metrics_advanced_enabled: input.enabled, updated_at: BigInt(Date.now()) },
				})
				.returning()

			if (!row) throw new Error('Failed to upsert user settings')

			logger.info({ targetUserId: input.userId, enabled: input.enabled }, 'Per-user advanced metrics updated')

			return { userId: input.userId, metricsAdvancedEnabled: row.metrics_advanced_enabled }
		},
	)
