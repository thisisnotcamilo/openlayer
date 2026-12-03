import { resolve } from 'node:path'

import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
} from '@openlayer/test-fixtures/external-test-services'
import { base } from '@openlayer/vitest-config'
import { defineConfig, mergeConfig } from 'vitest/config'

const defaultDatabaseUrl = formatPostgresDatabaseUrl(getExternalTestServicesConfig(), 'electric')

export default mergeConfig(
	base,
	defineConfig({
		test: {
			env: {
				DATABASE_URL: process.env.DATABASE_URL ?? defaultDatabaseUrl,
				// app-runtime (src/effects/app-runtime.ts) builds the live Effect S3 service at module load via
				// requireEnvironment(), so any suite importing a procedure or effect-base throws at collection
				// time without it. Tests that exercise S3 inject a fake layer; real values from the env still win.
				S3_ARTIFACTS_BUCKET: process.env.S3_ARTIFACTS_BUCKET ?? 'test-artifacts',
			},
			testTimeout: 15_000,
			// Default serial; the `unit` project opts into parallelism below. maxWorkers
			// only takes effect when fileParallelism is true (the unit project); when
			// fileParallelism is false Vitest forces maxWorkers to 1.
			fileParallelism: false,
			maxWorkers: 4,
			projects: [
				{
					extends: true,
					test: {
						name: 'unit',
						include: ['src/**/*.test.ts', 'test/**/*.test.ts', 'test/effect/**/*.vi.test.ts'],
						setupFiles: ['test/utils/setup-unit.ts'],
						exclude: [
							'test/learning/**',
							'test/authz/authorization-gates.test.ts',
							'test/auth/sign-in.test.ts',
							'test/auth/daemon-credentials.test.ts',
							'test/auth/setup-links.test.ts',
							'test/well-known-openlayer.test.ts',
							'test/procedures/events-create-status-advance.test.ts',
							'test/procedures/tasks-create-title-generation.test.ts',
						],
						globalSetup: ['test/utils/global-setup.ts'],
						// Each unit test file provisions its own unique random Postgres
						// database (see test/utils/test-db.ts), so files are safe to run in
						// parallel. Bounded to 4 workers to keep connection/CREATE-DROP-DATABASE
						// pressure well under postgres max_connections (500).
						fileParallelism: true,
						isolate: false,
					},
				},
				{
					extends: true,
					test: {
						name: 'unit-isolated',
						include: [
							'test/procedures/events-create-status-advance.test.ts',
							// Its @openlayer/ai vi.mock needs a fresh module registry; the
							// shared `unit` registry (isolate: false) applies mocks
							// order-dependently across files.
							'test/procedures/tasks-create-title-generation.test.ts',
							// Load the real app, whose database client is a module singleton.
							'test/authz/authorization-gates.test.ts',
							'test/auth/sign-in.test.ts',
							'test/auth/daemon-credentials.test.ts',
							'test/auth/setup-links.test.ts',
							// Stubs env before loading the real app, which reads the CORS allow-list at module load.
							'test/well-known-openlayer.test.ts',
						],
						globalSetup: ['test/utils/global-setup.ts'],
					},
				},
				{
					extends: true,
					test: {
						name: 'learning',
						include: ['test/learning/**/*.test.ts'],
						testTimeout: 120_000,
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
