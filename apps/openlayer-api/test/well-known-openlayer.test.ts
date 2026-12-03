import { CONTRACT_HASH } from '@openlayer/openlayer-api-contract/contract-hash'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const origins = {
	OPENLAYER_API_ORIGIN: 'https://openlayer.test:8445',
	OPENLAYER_SYNC_ORIGIN: 'https://openlayer.test:8446',
	APP_ORIGIN: 'https://openlayer.test',
	OPENLAYER_ALLOWED_ORIGINS: 'tauri://localhost',
}

describe('GET /.well-known/openlayer', () => {
	let fetchApp: (request: Request) => Response | Promise<Response>

	beforeAll(async () => {
		for (const [name, value] of Object.entries(origins)) vi.stubEnv(name, value)
		const { app } = await import('../src/app')
		fetchApp = (request) => app.fetch(request)
	})

	afterAll(() => {
		vi.unstubAllEnvs()
	})

	it('serves the server origins and contract hash without credentials', async () => {
		// Given a request with no cookie and no bearer token
		const response = await fetchApp(new Request('http://openlayer.test/.well-known/openlayer'))

		// Then the server answers with its configured origins and the hash of the contract it was built from
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({
			apiOrigin: origins.OPENLAYER_API_ORIGIN,
			syncOrigin: origins.OPENLAYER_SYNC_ORIGIN,
			appOrigin: origins.APP_ORIGIN,
			contractHash: CONTRACT_HASH,
		})
		expect(CONTRACT_HASH).toMatch(/^[0-9a-f]{64}$/)
	})

	it('allows the desktop webview origin through CORS', async () => {
		// Given a request from the Tauri webview
		const response = await fetchApp(
			new Request('http://openlayer.test/.well-known/openlayer', { headers: { Origin: 'tauri://localhost' } }),
		)

		// Then the response names that origin as allowed
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe('tauri://localhost')
	})
})
