import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { createComposeTeardownCommands } from '../lib/compose'
import { renderStackEnvLines } from '../lib/env-block'
import { createTestServicesManifest } from '../lib/manifest'

describe.skipIf(Boolean(process.env.CI))('stack-scoped test services', () => {
	it('renders isolated Compose and fixture configuration', async () => {
		const testServices = createTestServicesManifest({
			stackId: 'branch-a',
			composeProject: 'openlayer-branch-a',
			postgresPort: 61001,
			electricPort: 61002,
			rivetServicesPort: 61004,
		})
		const lines = renderStackEnvLines(
			{
				id: 'branch-a',
				composeProject: 'openlayer-branch-a',
				ports: { api: 60000 } as never,
				postgres: {
					postgresPort: 60001,
					postgresPassword: 'dev-secret',
					postgresVolume: 'dev-postgres',
					databaseUrl: 'postgresql://dev',
				},
				testServices,
			},
			'/tmp/registry.json',
		)

		expect(lines).toContain('OPENLAYER_TEST_COMPOSE_PROJECT=openlayer-branch-a-test')
		expect(lines).toContain('DEVSTACK_TEST_POSTGRES_PORT=61001')
		expect(lines).toContain('OPENLAYER_TEST_ELECTRIC_URL=http://127.0.0.1:61002')
		expect(lines.some((line) => /REDIS|KV_URL/u.test(line))).toBe(false)
		expect(lines).toContain('DEVSTACK_TEST_DURABLE_STREAMS_PORT=61004')
		expect(lines).toContain('OPENLAYER_TEST_DURABLE_STREAMS_ORIGIN=http://127.0.0.1:61004')
		expect(lines.some((line) => line.includes('NAT_MAP'))).toBe(false)

		const compose = await readFile(new URL('../../../../docker-compose.test.yml', import.meta.url), 'utf8')
		expect(compose).toContain('${OPENLAYER_TEST_COMPOSE_PROJECT:-openlayer_test}')
		expect(compose).toContain('${DEVSTACK_TEST_DURABLE_STREAMS_PORT:-18642}:4437')
	})

	it('tears down the manifest test project separately from development and removes legacy Redis volumes', () => {
		const commands = createComposeTeardownCommands({
			worktreePath: '/tmp/branch-a',
			composeProject: 'openlayer-branch-a',
			testServices: { composeProject: 'openlayer-branch-a-test' },
		} as never)

		expect(commands.map((command) => command.args.join(' '))).toEqual([
			expect.stringContaining('-p openlayer-branch-a down --volumes --remove-orphans'),
			expect.stringContaining('-p openlayer-branch-a-test down --volumes --remove-orphans'),
			'volume rm --force openlayer-branch-a-redis openlayer-branch-a-test-redis',
		])
	})
})
