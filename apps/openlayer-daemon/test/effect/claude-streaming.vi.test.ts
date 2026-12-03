import type { SDKPartialAssistantMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ChangeEvent } from '@durable-streams/state'
import { describe, it } from '@effect/vitest'
import type { StreamEvent } from '@openlayer/streams/events'
import { Effect, Layer, Ref } from 'effect'
import { expect } from 'vitest'

import { handleClaudeStreamEvent } from '../../src/agents/claudecode/stream-event-handler'
import {
	DurableStreamWriter,
	StreamProducer,
	StreamProducerLive,
} from '../../src/effects/services/stream-producer/stream-producer.service'

type ClaudeStreamEvent = SDKPartialAssistantMessage['event']

describe('Claude stream events', () => {
	it.effect('writes the text of each text_delta to the durable stream', () =>
		Effect.gen(function* () {
			// Given a durable stream writer that records every appended event
			const events = yield* Ref.make<Array<ChangeEvent<StreamEvent>>>([])
			const writer = Layer.succeed(DurableStreamWriter, {
				sessionId: 'session-1',
				append: (event) => Ref.update(events, (recorded) => [...recorded, event]),
				flush: () => Effect.void,
			})
			const claudeEvents = [
				{ type: 'message_start' },
				{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
				{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello, ' } },
				{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'world' } },
				{ type: 'content_block_stop', index: 0 },
				{ type: 'message_stop' },
			] as Array<ClaudeStreamEvent>

			// When Claude streams a text block in two deltas
			yield* Effect.gen(function* () {
				const producer = yield* StreamProducer
				for (const event of claudeEvents) yield* handleClaudeStreamEvent(event, producer)
			}).pipe(Effect.provide(StreamProducerLive.pipe(Layer.provide(writer))))

			// Then the stream carries both chunks in order, so the UI renders the answer as it streams
			const textDeltas = (yield* Ref.get(events))
				.filter((event) => event.type === 'text_delta')
				.map((event) => (event.value as { content: string }).content)
			expect(textDeltas).toEqual(['Hello, ', 'world'])
		}),
	)
})
