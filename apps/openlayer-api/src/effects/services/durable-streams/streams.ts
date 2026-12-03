import { DurableStream, DurableStreamError, IdempotentProducer } from '@durable-streams/client'
import { rowsVisibleToUser } from '@openlayer/db/authz'
import { conversationEvents } from '@openlayer/db/tables/conversation-events'
import { sessions } from '@openlayer/db/tables/sessions'
import { decodeLegacyJsonbString } from '@openlayer/db/utils/jsonb-parser'
import { DURABLE_STREAM_CREATE_BACKOFF_OPTIONS } from '@openlayer/streams/config'
import type { StreamEvent } from '@openlayer/streams/events'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { Context, Data, Duration, Effect, Layer } from 'effect'

import { PostgresDb, type PostgresDbClient, PostgresDbLive } from '../postgres/postgres-db.service'
import { DurableStreamsConfig, DurableStreamsConfigLive } from './durable-streams-config.service'

export type StreamAuth = { userId: string }

type StreamHydrationStatus = 'created' | 'hydrated' | 'exists'

export type StreamHydrationResult = {
	sessionId: string
	status: StreamHydrationStatus
	eventCount?: number
}

// Bounded so a request for many streams cannot drain the DB pool or overload the DSS server.
const STREAM_HYDRATION_CONCURRENCY = 4

class StreamCheckError extends Data.TaggedError('StreamCheckError')<{
	streamCause: unknown
	message: string
}> {}

class StreamCreateError extends Data.TaggedError('StreamCreateError')<{
	streamCause: unknown
	message: string
}> {}

class StreamCreateConflict extends Data.TaggedError('StreamCreateConflict')<{
	streamCause: unknown
	message: string
}> {}

class StreamHydrationError extends Data.TaggedError('StreamHydrationError')<{
	streamCause: unknown
	message: string
}> {}

class LoadSessionEventsForHydrationError extends Data.TaggedError('LoadSessionEventsForHydrationError')<{
	streamCause: unknown
	message: string
}> {}

class ProducerFlushError extends Data.TaggedError('ProducerFlushError')<{
	streamCause: unknown
	message: string
}> {}

class ProducerDetachError extends Data.TaggedError('ProducerDetachError')<{
	streamCause: unknown
	message: string
}> {}

class DurableStreamSessionUnavailableError extends Data.TaggedError('DurableStreamSessionUnavailableError')<{
	operation: string
	cause: unknown
}> {}

export type DurableStreamSessionError = DurableStreamSessionUnavailableError

// StreamDB (https://durablestreams.com/stream-db) reads the Durable State protocol, so each StreamEvent is wrapped as a state insert.
const toStateEvent = (event: StreamEvent) => ({
	type: event.type,
	key: event.id,
	value: event,
	headers: {
		operation: 'insert',
		timestamp: new Date(event.timestamp).toISOString(),
	},
})

// A stable producer ID makes concurrent hydrations of one stream idempotent on the Durable Streams server, so racing snapshots cannot duplicate events.
const hydrationProducerId = (sessionId: string) => `openlayer-api:hydrate:${sessionId}`

export const streamExists = (sessionId: string) =>
	Effect.gen(function* () {
		const config = yield* DurableStreamsConfig
		const url = config.streamUrl(sessionId)
		yield* Effect.logInfo('Checking durable stream existence').pipe(
			Effect.annotateLogs({ sessionId, url, durableStreamsOrigin: config.origin }),
		)

		const response = yield* Effect.tryPromise({
			try: async () => {
				return await fetch(url, { method: 'HEAD' })
			},
			catch: (cause) =>
				new StreamCheckError({
					streamCause: cause,
					message: 'Failed to check durable stream lifecycle state',
				}),
		}).pipe(Effect.tapError((error) => Effect.logError('Durable stream HEAD request failed', error)))

		const nextOffset = response.headers.get('Stream-Next-Offset')
		yield* Effect.logInfo('Durable stream HEAD response').pipe(
			Effect.annotateLogs({ sessionId, url, status: response.status, ok: response.ok, nextOffset }),
		)

		if (response.status === 404) return false
		if (response.ok) return nextOffset === '0000000000000000_0000000000000000' ? 'empty' : 'exists'
		return yield* Effect.fail(
			new StreamCheckError({
				streamCause: new Error(`Unexpected stream HEAD status ${response.status}`),
				message: 'Failed to check durable stream lifecycle state',
			}),
		)
	})

export const createStream = (sessionId: string) =>
	Effect.gen(function* () {
		const config = yield* DurableStreamsConfig
		const url = config.streamUrl(sessionId)
		yield* Effect.logInfo('Creating durable stream').pipe(Effect.annotateLogs({ sessionId, url }))

		yield* Effect.tryPromise({
			try: async (signal) => {
				const stream = new DurableStream({
					url,
					contentType: config.contentType,
					backoffOptions: DURABLE_STREAM_CREATE_BACKOFF_OPTIONS,
					signal,
				})
				await stream.create({ ttlSeconds: config.ttlSeconds })
			},
			catch: (cause) => {
				if (cause instanceof DurableStreamError && cause.code === 'CONFLICT_EXISTS') {
					return new StreamCreateConflict({
						streamCause: cause,
						message: 'Durable stream already exists',
					})
				}

				return new StreamCreateError({
					streamCause: cause,
					message: 'Failed to create durable stream',
				})
			},
		}).pipe(Effect.tapError((error) => Effect.logError('Durable stream PUT request failed', error)))

		yield* Effect.logInfo('Durable stream created').pipe(Effect.annotateLogs({ sessionId, url }))
	})

const idempotentPublishEventsToStream = (sessionId: string, events: StreamEvent[]) =>
	Effect.gen(function* () {
		if (events.length === 0) return

		const config = yield* DurableStreamsConfig
		const producer = yield* Effect.try({
			try: () => {
				const handle = new DurableStream({
					url: config.streamUrl(sessionId),
					contentType: config.contentType,
				})

				const producer = new IdempotentProducer(handle, hydrationProducerId(sessionId), {
					epoch: 0,
					autoClaim: false,
					lingerMs: 0,
					maxInFlight: 1,
				})
				for (const event of events) {
					producer.append(JSON.stringify(toStateEvent(event)))
				}

				return producer
			},
			catch: (cause) =>
				new StreamHydrationError({
					streamCause: cause,
					message: 'Failed to append durable stream hydration events',
				}),
		})

		// Bounded so the daemon's awaited ensureStreamHydrated call cannot hang session startup on a stuck flush.
		const flush = Effect.tryPromise({
			try: () => producer.flush(),
			catch: (cause) =>
				new ProducerFlushError({
					streamCause: cause,
					message: 'Failed to flush durable stream hydration producer',
				}),
		}).pipe(
			Effect.timeout(Duration.seconds(5)),
			Effect.catchTag('TimeoutError', () =>
				Effect.fail(
					new ProducerFlushError({
						streamCause: new Error('timeout'),
						message: 'Durable stream hydration flush timed out after 5s',
					}),
				),
			),
		)

		const detach = Effect.tryPromise({
			try: () => producer.detach(),
			catch: (cause) =>
				new ProducerDetachError({
					streamCause: cause,
					message: 'Failed to detach durable stream hydration producer',
				}),
		}).pipe(
			Effect.timeout(Duration.seconds(5)),
			Effect.catchTag('TimeoutError', () =>
				Effect.fail(
					new ProducerDetachError({
						streamCause: new Error('timeout'),
						message: 'Durable stream hydration detach timed out after 5s',
					}),
				),
			),
		)

		return yield* flush.pipe(
			Effect.catch((flushError) => detach.pipe(Effect.flatMap(() => Effect.fail(flushError)))),
			Effect.flatMap(() => detach),
		)
	})

const loadHydrationEvents = (sessionId: string) =>
	Effect.gen(function* () {
		const postgres = yield* PostgresDb

		const rows = yield* postgres
			.query(
				postgres.client
					.select()
					.from(conversationEvents)
					.where(eq(conversationEvents.session_id, sessionId))
					.orderBy(asc(conversationEvents.created_at), asc(conversationEvents.id)),
			)
			.pipe(
				Effect.mapError(
					(cause) =>
						new LoadSessionEventsForHydrationError({
							streamCause: cause,
							message: 'Failed to load session events for stream hydration',
						}),
				),
			)

		const events: StreamEvent[] = []
		for (const row of rows) {
			const timestamp = Number(row.created_at)

			events.push({
				id: row.id,
				type: 'conversation_event',
				conversation_event_id: row.id,
				session_id: sessionId,
				message_seq: -1,
				timestamp,
				coding_agent_event_id: row.coding_agent_event_id,
				coding_agent_session_id: row.coding_agent_session_id,
				resource_owner_user_id: row.resource_owner_user_id,
				task_id: row.task_id,
				event_type: row.event_type,
				role: row.role,
				content: row.content,
				tool_call_id: row.tool_call_id,
				tool_name: row.tool_name,
				tool_input_json: decodeLegacyJsonbString(row.tool_input_json),
				parent_tool_use_id: row.parent_tool_use_id,
				tool_result_for_id: row.tool_result_for_id,
				tool_result_content: row.tool_result_content,
				approval_status: row.approval_status,
				approval_id: row.approval_id,
				user_id: row.user_id,
				user_name: row.user_name,
				next_step_suggestion: decodeLegacyJsonbString(row.next_step_suggestion),
				input_tokens: row.input_tokens,
				output_tokens: row.output_tokens,
				run_index: row.run_index,
				created_at: Number(row.created_at),
				updated_at: Number(row.updated_at),
			})
		}

		return events
	})

export const hydrateStream = (sessionId: string) =>
	Effect.gen(function* () {
		const events = yield* loadHydrationEvents(sessionId)
		return yield* idempotentPublishEventsToStream(sessionId, events).pipe(Effect.as(events.length))
	})

const getOrHydrateOne = (sessionId: string) =>
	Effect.gen(function* () {
		const exists = yield* streamExists(sessionId)
		if (exists === 'exists') return { sessionId, status: 'exists' as const }
		const wasMissing = !exists

		if (wasMissing) {
			yield* createStream(sessionId).pipe(
				Effect.catchTag('StreamCreateConflict', () =>
					Effect.logInfo('Durable stream already created by concurrent hydrator').pipe(
						Effect.annotateLogs({ sessionId }),
					),
				),
			)
			const rechecked = yield* streamExists(sessionId)
			if (rechecked === 'exists') return { sessionId, status: 'exists' as const }
		}

		const eventCount = yield* hydrateStream(sessionId)
		if (eventCount === 0 && !wasMissing) return { sessionId, status: 'exists' as const }
		return { sessionId, status: eventCount > 0 ? ('hydrated' as const) : ('created' as const), eventCount }
	})

export const getOrHydrateAll = (sessionIds: string[]) =>
	Effect.all(
		sessionIds.map((sessionId) => getOrHydrateOne(sessionId)),
		{ concurrency: STREAM_HYDRATION_CONCURRENCY },
	).pipe(Effect.map((streams) => ({ streams })))

export const tryEnsureSessionStreamHydrated = async (
	sessionId: string,
	db: PostgresDbClient,
	lifecycle: 'create' | 'continue' | 'fork' | 'launch',
) => {
	try {
		const result = await Effect.runPromise(
			getOrHydrateOne(sessionId).pipe(
				Effect.provide(PostgresDbLive(db)),
				Effect.provide(DurableStreamsConfigLive),
			),
		)
		await Effect.runPromise(
			Effect.logInfo('Ensured durable stream for session lifecycle').pipe(
				Effect.annotateLogs({ sessionId, lifecycle, result }),
			),
		)
		return result
	} catch (error) {
		await Effect.runPromise(
			Effect.logError('Failed to ensure durable stream for session lifecycle', error).pipe(
				Effect.annotateLogs({
					sessionId,
					lifecycle,
					streamCause:
						error && typeof error === 'object' && 'streamCause' in error ? error.streamCause : undefined,
				}),
			),
		)
		return null
	}
}

const authorizeSessions = (input: { sessionIds: string[]; userId: string }) =>
	Effect.gen(function* () {
		const postgres = yield* PostgresDb

		const uniqueSessionIds = Array.from(new Set(input.sessionIds))
		if (uniqueSessionIds.length === 0) return new Set<string>()

		const rows = yield* postgres.query(
			postgres.client
				.select({ id: sessions.id })
				.from(sessions)
				.where(
					and(inArray(sessions.id, uniqueSessionIds), rowsVisibleToUser(sessions, { userId: input.userId })),
				),
		)

		return new Set(rows.map((row) => row.id))
	})

export class DurableStreamSessionService extends Context.Service<
	DurableStreamSessionService,
	{
		authorizeSessions: (input: {
			sessionIds: string[]
			userId: string
		}) => Effect.Effect<Set<string>, DurableStreamSessionError, PostgresDb>
		getOrHydrateSessions: (input: {
			sessionIds: string[]
			auth: StreamAuth
		}) => Effect.Effect<
			{ streams: StreamHydrationResult[] },
			DurableStreamSessionError,
			PostgresDb | DurableStreamsConfig
		>
		getOrHydrateSession: (input: {
			sessionId: string
			auth: StreamAuth
		}) => Effect.Effect<StreamHydrationResult, DurableStreamSessionError, PostgresDb | DurableStreamsConfig>
	}
>()('DurableStreamSessionService') {}

export const DurableStreamSessionServiceLive = Layer.effect(
	DurableStreamSessionService,
	Effect.succeed({
		authorizeSessions: (input) =>
			authorizeSessions(input).pipe(
				Effect.withSpan('durable_streams.authorize_sessions', {
					attributes: {
						session_count: input.sessionIds.length,
					},
				}),
				Effect.mapError(
					(cause) =>
						new DurableStreamSessionUnavailableError({
							operation: 'authorize sessions',
							cause,
						}),
				),
			),

		getOrHydrateSessions: (input) =>
			getOrHydrateAll(input.sessionIds).pipe(
				Effect.withSpan('durable_streams.get_or_hydrate_sessions', {
					attributes: {
						user_id: input.auth.userId,
						session_count: input.sessionIds.length,
					},
				}),
				Effect.mapError(
					(cause) =>
						new DurableStreamSessionUnavailableError({
							operation: 'hydrate sessions',
							cause,
						}),
				),
			),

		getOrHydrateSession: (input) =>
			getOrHydrateOne(input.sessionId).pipe(
				Effect.withSpan('durable_streams.get_or_hydrate_session', {
					attributes: {
						session_id: input.sessionId,
						user_id: input.auth.userId,
					},
				}),
				Effect.mapError(
					(cause) =>
						new DurableStreamSessionUnavailableError({
							operation: 'hydrate session',
							cause,
						}),
				),
			),
	}),
)
