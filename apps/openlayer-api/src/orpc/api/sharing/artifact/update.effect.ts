import { Access } from '@openlayer/db/authz'
import { artifacts } from '@openlayer/db/tables/artifacts'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { eq } from 'drizzle-orm'
import { Effect } from 'effect'

import { requireInstanceSettingsRow } from '../../../../db/organization-settings'
import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { getTransactionId } from '../../../../effects/services/postgres/helpers'
import { requireTaskAccess } from '../../../../effects/services/postgres/helpers'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import { effectOrpcBase } from '../../../effect-base'

export const updateArtifactSharingProcedure = effectOrpcBase.sharing.artifact.update.effect(function* ({
	input,
	context,
	errors,
}) {
	const postgres = yield* PostgresDb
	const { artifactId, permission: requestedPermission } = input
	const { userId } = context.auth

	const result = yield* postgres
		.transaction((tx) =>
			Effect.gen(function* () {
				// FOR SHARE on the settings row keeps this check and the write below from interleaving
				// with an admin turning public links off (organizations-settings-set takes FOR NO KEY UPDATE).
				const settings = requireInstanceSettingsRow(
					yield* tx.query(tx.client.select().from(organizationSettings).for('share')),
				)
				if (!settings.enable_creating_publicly_shareable_links) {
					return yield* Effect.fail(
						errors.FEATURE_DISABLED_BY_ORG({
							data: { message: 'Your organization has disabled shareable links' },
						}),
					)
				}

				const [artifact] = yield* tx.query(
					tx.client.select().from(artifacts).where(eq(artifacts.id, artifactId)).limit(1),
				)

				if (!artifact) {
					return yield* Effect.fail(errors.NOT_FOUND({ data: { message: 'Artifact not found' } }))
				}

				if (!artifact.task_id) {
					return yield* Effect.fail(errors.NOT_FOUND({ data: { message: 'Artifact not found' } }))
				}
				yield* requireTaskAccess(
					tx,
					{
						taskId: artifact.task_id,
						userId,
					},
					Access.prompt,
				)

				const transactionId = yield* getTransactionId(tx)
				if (requestedPermission === 'view' || requestedPermission === 'comment') {
					const shareKey = artifact.share_key ?? crypto.randomUUID()

					const [updated] = yield* tx.query(
						tx.client
							.update(artifacts)
							.set({
								share_key: shareKey,
								shared_by: userId,
								share_enabled: true,
								public_permission: requestedPermission,
							})
							.where(eq(artifacts.id, artifactId))
							.returning(),
					)

					return {
						transactionId,
						shareKey: updated?.share_key ?? shareKey,
						permission: requestedPermission,
					}
				}

				yield* tx.query(
					tx.client
						.update(artifacts)
						.set({ share_enabled: false, public_permission: 'off' })
						.where(eq(artifacts.id, artifactId)),
				)

				return {
					transactionId,
					shareKey: artifact.share_key,
					permission: 'off' as const,
				}
			}),
		)
		.pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTags({
				TaskNotFoundError: () => Effect.fail(errors.NOT_FOUND({ data: { message: 'Artifact not found' } })),
				TaskPermissionDeniedError: () =>
					Effect.fail(errors.FORBIDDEN({ data: { message: 'Edit access is required to change sharing.' } })),
				PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
				PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
			}),
		)

	yield* Effect.logInfo('Artifact sharing updated').pipe(
		Effect.annotateLogs({ artifactId, permission: requestedPermission, userId }),
	)

	return result
})
