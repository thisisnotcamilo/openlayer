import { describe, expect, it, vi } from 'vitest'

import { renderCaddyConfig } from '../lib/caddy'
import { renderStackEnvLines } from '../lib/env-block'
import { createApiManifest, createElectricManifest, createPostgresManifest } from '../lib/manifest'
import type { StackRecord } from '../lib/registry'
import { createStackRoutes } from '../lib/routes'
import { waitForWebRoute } from '../lib/web-readiness'

function stack(id: string, ui: number): StackRecord {
	const routes = createStackRoutes(id)
	const ports = {
		ui,
		api: ui + 2,
		electricProxy: ui + 3,
		docs: ui + 4,
		adminApi: ui + 5,
		adminUi: ui + 6,
		postgres: ui + 7,
		electric: ui + 8,
		rivetServices: ui + 10,
		minioApi: ui + 11,
		minioConsole: ui + 12,
		tanstackDevtools: ui + 13,
		testPostgres: ui + 14,
		testElectric: ui + 15,
		testRivetServices: ui + 17,
		zitadelApi: ui + 18,
		zitadelLogin: ui + 19,
	}
	return {
		id,
		displayName: id,
		worktreePath: `/tmp/${id}`,
		composeProject: `openlayer-${id}`,
		tauriSuffix: id,
		ports,
		routes,
		postgres: createPostgresManifest({ composeProject: `openlayer-${id}`, postgresPort: ports.postgres }),
		api: createApiManifest(ports.api, routes.api),
		electric: createElectricManifest({
			stackId: id,
			electricPort: ports.electric,
			electricProxyPort: ports.electricProxy,
		}),
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	}
}

describe.skipIf(Boolean(process.env.CI))('openlayer browser stack routes', () => {
	it('projects dedicated web ports, browser origins, and the stack sync origin', () => {
		const record = stack('web-a', 43100)
		const lines = renderStackEnvLines(record, '/tmp/registry.json')

		expect(lines).toContain('OPENLAYER_UI_PORT=43100')
		expect(lines).toContain(`OPENLAYER_UI_TANSTACK_DEVTOOLS_PORT=${record.ports.tanstackDevtools}`)
		expect(lines).toContain('VITE_PUBLIC_OPENLAYER_API_ORIGIN=https://api.web-a.localhost')
		expect(lines).toContain('VITE_PUBLIC_DEEP_LINK_SCHEME=openlayer-local-web-a')
		expect(lines).toContain('VITE_ADMIN_API_ORIGIN=https://admin-api.web-a.localhost')
		expect(lines).toContain('APP_ORIGIN=https://app.web-a.localhost')
		expect(lines).toContain('VITE_PUBLIC_SYNC_ORIGIN=https://sync.web-a.localhost')
		expect(lines.filter((line) => line.includes('CLOUD'))).toEqual([])
	})

	it('routes two stacks to their own UI backends', () => {
		const config = renderCaddyConfig([stack('web-a', 43100), stack('web-b', 43200)])

		for (const expected of [
			'https://app.web-a.localhost {',
			'reverse_proxy 127.0.0.1:43100',
			'https://app.web-b.localhost {',
			'reverse_proxy 127.0.0.1:43200',
		]) {
			expect(config).toContain(expected)
		}
	})

	it('waits for a browser route without contacting sync', async () => {
		const fetchRoute = vi
			.fn()
			.mockResolvedValueOnce(new Response('', { status: 503 }))
			.mockResolvedValueOnce(new Response('ok'))
		await waitForWebRoute('https://app.web-a.localhost', {
			intervalMs: 0,
			fetch: fetchRoute as unknown as typeof fetch,
		})
		expect(fetchRoute).toHaveBeenCalledTimes(2)
		expect(fetchRoute).toHaveBeenCalledWith('https://app.web-a.localhost')
	})
})
