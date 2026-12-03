import { defineConfig } from '@playwright/test'

export default defineConfig({
	testDir: './tests',
	globalSetup: './src/global-setup.ts',
	// One worker leaves memory for the devstack on a 16 GB laptop. Each slot has its own actors, host and daemon,
	// so raising this needs no spec change.
	workers: 1,
	// A retry would hide the flakes the soak run exists to find.
	retries: 0,
	forbidOnly: true,
	timeout: 120_000,
	expect: { timeout: 15_000 },
	reporter: [['list'], ['html', { open: 'never' }]],
	use: {
		// Global setup fails with the command to run when the root .env names no devstack.
		baseURL: process.env.APP_ORIGIN,
		// Caddy's internal CA signs every *.localhost route.
		ignoreHTTPSErrors: true,
		actionTimeout: 10_000,
		// Traces record request headers, session cookies included, so they stay off; pass --trace on to debug locally.
		trace: 'off',
		screenshot: 'only-on-failure',
		viewport: { width: 1600, height: 1000 },
	},
	projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
})
