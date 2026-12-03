import { Effect } from 'effect'

import { DurableStreamSessionService } from '../../../../effects/services/durable-streams/streams'
import { logger } from '../../../../logger'
import { effectOrpcBase } from '../../../effect-base'

export const getOrHydrateDurableStreamSessionsProcedure = effectOrpcBase.durableStreams.sessions.getOrHydrate.effect(
	function* ({ input, context, errors }) {
		const durableStreams = yield* DurableStreamSessionService
		const auth = {
			userId: context.auth.userId,
		}

		const requestedSessionIds = Array.from(new Set(input.sessionIds))
		yield* Effect.annotateCurrentSpan({
			user_id: auth.userId,
			session_count: requestedSessionIds.length,
		})

		const authorizedSessionIds = yield* durableStreams
			.authorizeSessions({
				sessionIds: requestedSessionIds,
				userId: auth.userId,
			})
			.pipe(
				Effect.tapError((e) => Effect.logError(e)),
				Effect.catchTag('DurableStreamSessionUnavailableError', () =>
					Effect.fail(errors.INTERNAL_SERVER_ERROR({})),
				),
			)

		const sessionSetsMatch =
			requestedSessionIds.length === authorizedSessionIds.size &&
			requestedSessionIds.every((sessionId) => authorizedSessionIds.has(sessionId))

		yield* Effect.suspend(() =>
			sessionSetsMatch
				? Effect.void
				: Effect.fail(new Error('User requested to hydrate sessions they are not authorized to access')),
		).pipe(
			Effect.tapError((error) => Effect.logError(error)),
			Effect.tapError((error) =>
				Effect.sync(() => {
					logger.error(error, {
						...auth,
						authorizedSessionIds: Array.from(authorizedSessionIds),
						requestedSessionIds,
					})
				}),
			),
			Effect.mapError(() =>
				errors.NOT_FOUND({ message: 'One or more of the requested session IDs was not found.' }),
			),
		)

		const result = yield* durableStreams.getOrHydrateSessions({ sessionIds: requestedSessionIds, auth }).pipe(
			Effect.tapError((e) => Effect.logError(e)),
			Effect.catchTag('DurableStreamSessionUnavailableError', () =>
				Effect.fail(errors.INTERNAL_SERVER_ERROR({})),
			),
		)

		yield* Effect.logInfo('Durable stream sessions hydrated').pipe(
			Effect.annotateLogs({
				userId: auth.userId,
				sessionCount: result.streams.length,
			}),
		)

		return result
	},
)
