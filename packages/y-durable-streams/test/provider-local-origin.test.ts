import { randomUUID } from 'node:crypto'

import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { expect } from 'vitest'

import { awaitSynced, createProvider, startGateway } from './fixtures'

describe('owned provider', () => {
	it.effect('publishes edits made in a transaction with an editor origin', () =>
		Effect.gen(function* () {
			// Given a connected peer, and an origin like the one y-prosemirror tags TipTap edits with
			const gateway = yield* Effect.acquireRelease(Effect.promise(startGateway), (g) => Effect.promise(g.stop))
			const id = randomUUID()
			const editor = yield* Effect.acquireRelease(
				Effect.sync(() => createProvider(gateway.baseUrl, id)),
				(p) => Effect.promise(p.stop),
			)
			yield* Effect.promise(() => editor.provider.connect())
			yield* awaitSynced(editor.provider)
			const editorOrigin = { key: 'y-sync$' }

			// When the peer edits inside doc.transact with that origin and flushes
			editor.doc.transact(() => editor.doc.getText('text').insert(0, 'typed in the editor'), editorOrigin)
			yield* Effect.promise(() => editor.provider.flush())

			// Then another peer that joins the document sees the edit
			const reader = yield* Effect.acquireRelease(
				Effect.sync(() => createProvider(gateway.baseUrl, id)),
				(p) => Effect.promise(p.stop),
			)
			yield* Effect.promise(() => reader.provider.connect())
			yield* awaitSynced(reader.provider)
			expect(reader.doc.getText('text').toString()).toBe('typed in the editor')
		}),
	)
})
