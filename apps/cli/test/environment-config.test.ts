import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const environmentKeys = [
	'PROD_API_ORIGIN',
	'PROD_SYNC_ORIGIN',
	'PROD_APP_ORIGIN',
	'OPENLAYER_API_ORIGIN',
	'OPENLAYER_SYNC_ORIGIN',
	'OPENLAYER_APP_ORIGIN',
] as const

const originalEnvironment = new Map(environmentKeys.map((key) => [key, process.env[key]]))

beforeEach(() => {
	process.env.PROD_API_ORIGIN = 'https://api.prod.test'
	process.env.PROD_SYNC_ORIGIN = 'https://sync.prod.test'
	process.env.PROD_APP_ORIGIN = 'https://app.prod.test'
	process.env.OPENLAYER_API_ORIGIN = 'https://api.override.test'
	process.env.OPENLAYER_SYNC_ORIGIN = 'https://sync.override.test'
	process.env.OPENLAYER_APP_ORIGIN = 'https://app.override.test'
	vi.resetModules()
})

afterEach(() => {
	for (const key of environmentKeys) {
		const value = originalEnvironment.get(key)
		if (value === undefined) delete process.env[key]
		else process.env[key] = value
	}
	vi.resetModules()
})

describe('resolveEnvironmentConfigOrNull', () => {
	test('uses runtime endpoint overrides for local development', async () => {
		const { resolveEnvironmentConfigOrNull } = await import('../src/lib/macros')

		expect(resolveEnvironmentConfigOrNull('local')).toMatchObject({
			apiOrigin: 'https://api.override.test',
			syncOrigin: 'https://sync.override.test',
			appOrigin: 'https://app.override.test',
		})
	})

	test('configures the instance from its four baked origins, ignoring runtime overrides', async () => {
		const { resolveEnvironmentConfigOrNull } = await import('../src/lib/macros')

		expect(resolveEnvironmentConfigOrNull('prod')).toEqual({
			apiOrigin: 'https://api.prod.test',
			syncOrigin: 'https://sync.prod.test',
			appOrigin: 'https://app.prod.test',
		})
	})
})
