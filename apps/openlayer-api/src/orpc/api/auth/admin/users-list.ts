import { userSettings } from '@openlayer/db/tables/user-settings'
import { Identity } from '@openlayer/identity'
import { MembershipStatusSchema } from '@openlayer/openlayer-api-contract/types/membership'
import { Effect } from 'effect'

import { apiBaseForOrganizationAdmin } from '../../../base'
import { USER_SETTINGS_DEFAULTS } from '../../../user-settings-defaults'

export const listAdminUsersProcedure = apiBaseForOrganizationAdmin.auth.admin.users.list.handler(
	async ({ context }) => {
		const {
			services: { db, effectRuntime },
		} = context

		const [members, settingsRows] = await Promise.all([
			effectRuntime.runPromise(
				Effect.gen(function* () {
					const identity = yield* Identity
					return yield* identity.directory.listMembers({
						statuses: ['active', 'inactive'],
					})
				}),
			),
			db
				.select({
					user_id: userSettings.user_id,
					metrics_advanced_enabled: userSettings.metrics_advanced_enabled,
				})
				.from(userSettings),
		])

		const metricsAdvancedByUserId = new Map(settingsRows.map((row) => [row.user_id, row.metrics_advanced_enabled]))

		return {
			users: members.map(({ user, role, membershipId, status, createdAt }) => ({
				id: user.id,
				email: user.email,
				firstName: user.firstName ?? undefined,
				lastName: user.lastName ?? undefined,
				profilePictureUrl: user.profilePictureUrl ?? undefined,
				role,
				membershipId,
				status: MembershipStatusSchema.parse(status),
				createdAt: new Date(createdAt).toISOString(),
				metricsAdvancedEnabled:
					metricsAdvancedByUserId.get(user.id) ?? USER_SETTINGS_DEFAULTS.metrics_advanced_enabled,
			})),
		}
	},
)
