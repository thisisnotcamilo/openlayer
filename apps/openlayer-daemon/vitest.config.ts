import { resolve } from 'node:path'

import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
} from '@openlayer/test-fixtures/external-test-services'
import { base } from '@openlayer/vitest-config'
import { defineConfig, mergeConfig } from 'vitest/config'

const bunFileImportForVitest = () => ({
	name: 'bun-file-import-for-vitest',
	enforce: 'pre' as const,
	transform(code: string, id: string) {
		if (
			!id.includes('/src/plugins/bundled-openlayer-plugin.ts') &&
			!id.includes('/src/plugins/bundled-rpi-plugin.ts')
		) {
			return null
		}

		const transformed = code.replace(
			/import (\w+) from '([^']+)' with \{[\s\S]*?type:\s*'file',?[\s\S]*?\}/g,
			"const $1 = __vitestFileResolve(import.meta.dirname, '$2')",
		)

		return {
			code: `import { resolve as __vitestFileResolve } from 'node:path'\n${transformed}`,
			map: null,
		}
	},
})

const testDatabaseUrl = formatPostgresDatabaseUrl(getExternalTestServicesConfig(), 'electric')

export default mergeConfig(
	base,
	defineConfig({
		root: import.meta.dirname,
		plugins: [bunFileImportForVitest()],
		test: {
			testTimeout: 120_000,
			// The origins are read from env at import, so pin them here: tests assert against these
			// instead of whatever the developer's .env happens to hold, and the app/cloud pair stays
			// distinguishable.
			env: {
				OPENLAYER_APP_ORIGIN: 'https://app.vitest.test',
			},
			projects: [
				{
					extends: true,
					test: {
						name: 'unit',
						include: ['src/**/*.test.ts', 'test/**/*.test.ts', 'test/effect/**/*.vi.test.ts'],
						exclude: [
							'test/learning/**',
							'test/integration/**',
							'test/database/**',
							'test/effect/fold-event-log-session.vi.test.ts',
							'test/effect/fold-session-launch.vi.test.ts',
							'test/effect/fold-streaming.vi.test.ts',
						],
						maxWorkers: 4,
					},
				},
				{
					extends: true,
					test: {
						name: 'database',
						// These import openlayer-api's runtime, so they need its env: the defaults of openlayer-api's
						// vitest config, which point at the test-services Postgres (scripts/test-services-up.ts).
						env: {
							DATABASE_URL: process.env.DATABASE_URL ?? testDatabaseUrl,
							S3_ARTIFACTS_BUCKET: process.env.S3_ARTIFACTS_BUCKET ?? 'test-artifacts',
						},
						include: [
							'test/database/**/*.test.ts',
							'test/effect/fold-event-log-session.vi.test.ts',
							'test/effect/fold-session-launch.vi.test.ts',
							'test/effect/fold-streaming.vi.test.ts',
						],
						testTimeout: 120_000,
					},
				},
				{
					extends: true,
					test: {
						name: 'integration',
						include: ['test/integration/**/*.test.ts'],
						testTimeout: 120_000,
					},
				},
				{
					extends: true,
					test: {
						name: 'learning',
						include: ['test/learning/**/*.test.ts'],
						testTimeout: 180_000,
					},
				},
			],
		},
		resolve: {
			alias: {
				'@': resolve(import.meta.dirname, 'src'),
			},
		},
	}),
)
