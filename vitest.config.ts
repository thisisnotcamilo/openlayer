import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		environment: 'node',
		globals: true,
		pool: 'forks',
		testTimeout: 15_000,
		include: ['scripts/**/*.test.ts', '.claude/hooks/**/*.test.ts', 'tools/oxlint/**/*.test.ts'],
	},
})
