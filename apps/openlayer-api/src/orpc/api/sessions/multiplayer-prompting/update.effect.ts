import { Access, canEndSessionInvitations, hasAccess, loadTaskAccess } from '@openlayer/db/authz'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { sessions } from '@openlayer/db/tables/sessions'
import type { MultiplayerPromptingDuration } from '@openlayer/openlayer-api-contract/api/sessions/multiplayer-prompting/update'
import { eq } from 'drizzle-orm'
import { Clock, Data, Effect } from 'effect'

import { requireInstanceSettingsRow } from '../../../../db/organization-settings'
import { mapPostgresErrorToResponse } from '../../../../effects/services/postgres/error-mapping'
import { getTransactionId } from '../../../../effects/services/postgres/helpers'
import { PostgresDb } from '../../../../effects/services/postgres/postgres-db.service'
import {
	getSessionAccessControlLevel,
	SessionDoesNotExistError,
} from '../../../../lib/session-multiplayer-prompting-auth'
import { logger } from '../../../../logger'
import { effectOrpcBase } from '../../../effect-base'

class MultiplayerPromptingForbiddenError extends Data.TaggedError('MultiplayerPromptingForbiddenError') {}
class MultiplayerPromptingFeatureDisabledError extends Data.TaggedError('MultiplayerPromptingFeatureDisabledError') {}
class InvalidMultiplayerPromptingSettingsError extends Data.TaggedError('InvalidMultiplayerPromptingSettingsError')<{
	message: string
}> {}

const DURATION_MILLIS: Record<Exclude<MultiplayerPromptingDuration, 'unlimited'>, number> = {
	'15m': 15 * 60_000,
	'30m': 30 * 60_000,
	'1h': 60 * 60_000,
	'2h': 2 * 60 * 60_000,
	'1d': 24 * 60 * 60_000,
}

export const updateMultiplayerPromptingEffectProcedure = effectOrpcBase.sessions.multiplayerPrompting.update.effect(
	function* ({ input, context, errors }) {
		const postgres = yield* PostgresDb
		const nowMillis = yield* Clock.currentTimeMillis
		const { userId } = context.auth

		const result = yield* postgres
			.transaction((transaction) =>
				Effect.gen(function* () {
					const [session] = yield* transaction.query(
						transaction.client
							.select()
							.from(sessions)
							.where(eq(sessions.id, input.sessionId))
							.for('no key update')
							.limit(1),
					)
					const accessLevel = session
						? yield* getSessionAccessControlLevel(
								transaction,
								{ sessionId: input.sessionId, actorUserId: userId },
								nowMillis,
							)
						: Access.none
					if (!session || accessLevel === Access.none) {
						return yield* Effect.fail(new SessionDoesNotExistError({ sessionId: input.sessionId }))
					}
					const endsInvitations =
						!input.settings.enabled || (!input.settings.addUserIds && !input.settings.duration)
					const sessionTaskId = session.task_id
					const accessToTask =
						accessLevel !== Access.owner && endsInvitations && sessionTaskId
							? yield* transaction.run(() => loadTaskAccess(transaction.client, sessionTaskId, userId))
							: Access.none
					const mayUpdate =
						accessLevel === Access.owner ||
						(endsInvitations && canEndSessionInvitations(accessLevel, accessToTask))
					if (!mayUpdate) {
						return yield* Effect.fail(new MultiplayerPromptingForbiddenError())
					}

					const settings = requireInstanceSettingsRow(
						yield* transaction.query(
							transaction.client
								.select({ enabled: organizationSettings.multiplayer_prompting_enabled })
								.from(organizationSettings),
						),
					)
					if (!settings.enabled) return yield* Effect.fail(new MultiplayerPromptingFeatureDisabledError())

					const transactionId = yield* getTransactionId(transaction)
					if (!input.settings.enabled) {
						yield* transaction.query(
							transaction.client
								.update(sessions)
								.set({ multiplayer_prompting_user_ids: [], multiplayer_prompting_expires_at: null })
								.where(eq(sessions.id, input.sessionId)),
						)
						return { transactionId }
					}

					const additions = input.settings.addUserIds ?? []
					const removals = input.settings.removeUserIds ?? []
					if (additions.some((id) => removals.includes(id))) {
						return yield* Effect.fail(
							new InvalidMultiplayerPromptingSettingsError({
								message: 'A user cannot be added and removed in the same update',
							}),
						)
					}
					if (additions.includes(userId)) {
						return yield* Effect.fail(
							new InvalidMultiplayerPromptingSettingsError({
								message: 'The session owner cannot be added as a prompter',
							}),
						)
					}

					const removeSet = new Set(removals)
					const roster = session.multiplayer_prompting_user_ids.filter((id) => !removeSet.has(id))
					for (const id of additions) if (!roster.includes(id)) roster.push(id)
					if (roster.length === 0) {
						return yield* Effect.fail(
							new InvalidMultiplayerPromptingSettingsError({
								message: 'At least one teammate must have prompt access',
							}),
						)
					}

					let startedAt = session.multiplayer_prompting_started_at
					let expiresAt = session.multiplayer_prompting_expires_at
					if (input.settings.duration) {
						startedAt = BigInt(nowMillis)
						expiresAt =
							input.settings.duration === 'unlimited'
								? null
								: BigInt(nowMillis + DURATION_MILLIS[input.settings.duration])
					}
					if (startedAt === null || (expiresAt !== null && expiresAt <= BigInt(nowMillis))) {
						return yield* Effect.fail(
							new InvalidMultiplayerPromptingSettingsError({
								message: 'A duration is required to start or restart prompt access',
							}),
						)
					}

					const taskId = session.task_id
					if (!taskId) {
						return yield* Effect.fail(
							new InvalidMultiplayerPromptingSettingsError({
								message:
									'Could not share this session for prompting. It belongs to no task; move it to a task first.',
							}),
						)
					}
					for (const invitee of additions) {
						const inviteeAccess = yield* transaction.run(() =>
							loadTaskAccess(transaction.client, taskId, invitee),
						)
						if (!hasAccess(inviteeAccess, Access.prompt)) {
							return yield* Effect.fail(
								new InvalidMultiplayerPromptingSettingsError({
									message:
										'Could not invite a teammate who cannot prompt this task. Share the task with them for editing first.',
								}),
							)
						}
					}

					yield* transaction.query(
						transaction.client
							.update(sessions)
							.set({
								multiplayer_prompting_user_ids: roster,
								multiplayer_prompting_started_at: startedAt,
								multiplayer_prompting_expires_at: expiresAt,
							})
							.where(eq(sessions.id, input.sessionId)),
					)

					return { transactionId }
				}),
			)
			.pipe(
				Effect.tapError((error) => Effect.sync(() => logger.error(error, { sessionId: input.sessionId }))),
				Effect.catchTags({
					SessionDoesNotExistError: () =>
						Effect.fail(errors.NOT_FOUND({ data: { message: 'Session not found' } })),
					MultiplayerPromptingForbiddenError: () =>
						Effect.fail(
							errors.FORBIDDEN({ data: { message: 'Only the session owner can manage prompt access' } }),
						),
					MultiplayerPromptingFeatureDisabledError: () =>
						Effect.fail(errors.FORBIDDEN({ data: { message: 'Multiplayer Prompting is disabled' } })),
					InvalidMultiplayerPromptingSettingsError: ({ message }) =>
						Effect.fail(errors.BAD_REQUEST({ data: { message } })),
					PostgresDbQueryError: (error) => mapPostgresErrorToResponse(error, errors),
					PostgresDbTransactionError: (error) => mapPostgresErrorToResponse(error, errors),
				}),
			)

		return result
	},
)
