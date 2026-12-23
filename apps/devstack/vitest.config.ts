import { base, projects } from '@openlayer/vitest-config'
import { defineConfig, mergeConfig } from 'vitest/config'

export default mergeConfig(
	base,
	defineConfig({
		test: {
			projects: projects({
				unit: {
					include: ['src/**/*.test.ts'],
					testTimeout: 120_000,
				},
			}),
		},
	}),
)
