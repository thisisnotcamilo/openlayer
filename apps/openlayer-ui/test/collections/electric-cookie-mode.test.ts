import { authorizedFetch } from '@openlayer/auth-client'
import { CollectionHealthTracker } from '@openlayer/sync'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { createSessionsCollection } from '@/collections/electric/sessions'

const SYNC_ORIGIN = 'https://sync.openlayer.test'

describe('Electric collections in cookie mode', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	test('a shape request carries the session cookie and no Authorization header', async () => {
		// Given the web client's transport, which keeps the session in an httpOnly cookie,
		// and a proxy that holds every request open
		const sent: Request[] = []
		vi.stubGlobal(
			'fetch',
			vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
				const request = new Request(input, init)
				sent.push(request)
				return new Promise<Response>((_resolve, reject) => {
					request.signal.addEventListener('abort', () => reject(request.signal.reason))
				})
			}),
		)
		const collection = createSessionsCollection({
			syncOrigin: SYNC_ORIGIN,
			fetchClient: authorizedFetch(null),
			shouldRetryOnFailure: false,
			tracker: new CollectionHealthTracker({ collections: ['sessions'] }),
			logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
		})

		// When the collection starts syncing
		collection.startSyncImmediate()

		// Then the proxy receives a credentialed request without a bearer
		await vi.waitFor(() => expect(sent).toHaveLength(1))
		expect(sent[0]?.url.startsWith(`${SYNC_ORIGIN}/v2/sessions`)).toBe(true)
		expect(sent[0]?.credentials).toBe('include')
		expect(sent[0]?.headers.has('authorization')).toBe(false)
		await collection.cleanup()
	})
})
