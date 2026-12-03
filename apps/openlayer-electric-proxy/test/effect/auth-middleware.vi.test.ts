import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'

import type { AppConfig } from '../../src/app-config'
import { createAuthMiddleware } from '../../src/middleware'

function makeConfig(): AppConfig {
	return {
		electricShapeUrl: 'http://electric.test/v1/shape',
		// Unused here: these tests never send a Bearer header, so the JWT validator is never called.
		effectRuntime: {} as never,
		db: {} as never,
	} as unknown as AppConfig
}

describe('createAuthMiddleware', () => {
	it('returns 401 when no credentials are supplied', async () => {
		const app = new Hono()
		app.use(createAuthMiddleware(makeConfig()))
		app.get('/whoami', (c) => c.text('ok'))

		const res = await app.request('/whoami')

		expect(res.status).toBe(401)
	})
})
