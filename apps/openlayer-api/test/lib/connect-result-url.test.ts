import type { OpenlayerClient } from '@openlayer/openlayer-api-contract/types/client'
import { OPENLAYER_CLIENTS } from '@openlayer/openlayer-api-contract/types/client'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import {
	buildConnectResultUrl,
	type ConnectResultProvider,
	type ConnectResultStatus,
} from '../../src/lib/connect-result-url'

const STATUSES: readonly ConnectResultStatus[] = [
	'connected',
	'access_denied',
	'auth_failed',
	'invalid_link',
	'unavailable',
]
const PROVIDERS: readonly ConnectResultProvider[] = ['linear']

describe('buildConnectResultUrl', () => {
	let previousAppOrigin: string | undefined

	beforeAll(() => {
		previousAppOrigin = process.env.APP_ORIGIN
		process.env.APP_ORIGIN = 'https://app.example.test'
	})

	afterAll(() => {
		if (previousAppOrigin === undefined) delete process.env.APP_ORIGIN
		else process.env.APP_ORIGIN = previousAppOrigin
	})

	const matrix = PROVIDERS.flatMap((provider) =>
		OPENLAYER_CLIENTS.flatMap((client) => STATUSES.map((status) => ({ provider, client, status }))),
	)

	test.each(matrix)('$provider / $client / $status', ({ provider, client, status }) => {
		const url = new URL(buildConnectResultUrl({ provider, client, status }))

		// Every client resolves to APP_ORIGIN, including `native`.
		expect(url.origin).toBe('https://app.example.test')
		expect(url.pathname).toBe(`/connect/${provider}`)
		expect(url.searchParams.get('status')).toBe(status)
		expect(url.searchParams.get('client')).toBe(client)
	})

	test('carries the return client through unchanged', () => {
		for (const client of OPENLAYER_CLIENTS satisfies readonly OpenlayerClient[]) {
			const url = new URL(buildConnectResultUrl({ provider: 'linear', client, status: 'connected' }))
			expect(url.searchParams.get('client')).toBe(client)
		}
	})
})
