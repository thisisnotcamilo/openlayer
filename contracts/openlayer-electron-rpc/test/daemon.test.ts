import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from 'vitest'

import { DaemonLaunchResult, DaemonLifecycleEvent } from '../src/desktop-rpc.js'

describe('daemon contracts', () => {
	it('accepts both daemon launch results and rejects invalid success payloads', async () => {
		const results = [
			{ type: 'daemon_ready' },
			{ type: 'daemon_already_running', message: 'Matching daemon already owns the lease' },
		] as const
		for (const result of results) {
			await expect(Effect.runPromise(Schema.decodeUnknownEffect(DaemonLaunchResult)(result))).resolves.toEqual(
				result,
			)
		}
		await expect(
			Effect.runPromise(Schema.decodeUnknownEffect(DaemonLaunchResult)({ type: 'daemon_already_running' })),
		).rejects.toBeDefined()
		await expect(
			Effect.runPromise(Schema.decodeUnknownEffect(DaemonLaunchResult)({ type: 'daemon_starting' })),
		).rejects.toBeDefined()
	})

	it('round-trips every lifecycle event', async () => {
		const events = [
			{ _tag: 'UnexpectedExit', userId: 'user-1', exitCode: 1 },
			{ _tag: 'RestartSucceeded', userId: 'user-1', pid: 124 },
			{ _tag: 'RestartFailed', userId: 'user-1', message: 'failed' },
			{ _tag: 'AuthenticationFailed', userId: 'user-1', message: 'sign in' },
		] as const
		for (const event of events) {
			const encoded = await Effect.runPromise(Schema.encodeEffect(DaemonLifecycleEvent)(event))
			await expect(Effect.runPromise(Schema.decodeUnknownEffect(DaemonLifecycleEvent)(encoded))).resolves.toEqual(
				event,
			)
		}
	})
})
