import path from 'node:path'

import { base } from '@openlayer/vitest-config'
import { defineConfig, mergeConfig } from 'vitest/config'

// Vitest applies VITEST_MAX_WORKERS to every project after fileParallelism, which would run the database files,
// each of which truncates the one shared Electric database, in parallel. Only the unit project takes the cap.
const unitMaxWorkers = Number(process.env.VITEST_MAX_WORKERS) || 8
delete process.env.VITEST_MAX_WORKERS

const databaseTests = [
	'test/daemon-access.test.ts',
	'test/response-editor-collaboration-*.test.ts',
	'test/queries.session-access.test.ts',
	'test/v1.tasks.test.ts',
	'test/v1.sessions-by-host.test.ts',
	'test/v1.tasks.$taskId.artifacts.test.ts',
	'test/v1.shared-artifacts.test.ts',
	'test/v1.shared-artifact-comments.test.ts',
	'test/v1.daemon-approvals.test.ts',
	'test/v2.*.test.ts',
	'test/v3.agent-slash-commands.test.ts',
	'test/v3.online-hosts.test.ts',
	'test/on-demand-partial-updates.test.ts',
	'test/streams.access.test.ts',
	'test/rust-durable-streams-compatibility.test.ts',
	'test/workspace-setup-routes.test.ts',
]

export default mergeConfig(
	base,
	defineConfig({
		resolve: {
			alias: {
				'@': path.resolve(__dirname, './src'),
			},
		},
		test: {
			testTimeout: 60_000,
			projects: [
				{
					extends: true,
					test: {
						name: 'unit',
						include: ['test/**/*.test.ts'],
						exclude: databaseTests,
						maxWorkers: unitMaxWorkers,
					},
				},
				{
					extends: true,
					test: {
						name: 'database',
						include: databaseTests,
						fileParallelism: false,
						maxWorkers: 1,
					},
				},
			],
		},
	}),
)
