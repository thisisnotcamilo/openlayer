import { parseArgs } from 'node:util'

import { embedPhotonWasmPlugin } from '../../scripts/bun-build-plugins/embed-photon-wasm'

const TARGETS = {
	'darwin-arm64': { target: 'bun-darwin-arm64' as Bun.Build.CompileTarget, outfile: 'dist/openlayer-darwin-arm64' },
	'darwin-x64': {
		target: 'bun-darwin-x64-baseline' as Bun.Build.CompileTarget,
		outfile: 'dist/openlayer-darwin-x64',
	},
	'linux-arm64': { target: 'bun-linux-arm64' as Bun.Build.CompileTarget, outfile: 'dist/openlayer-linux-arm64' },
	'linux-x64': { target: 'bun-linux-x64-baseline' as Bun.Build.CompileTarget, outfile: 'dist/openlayer-linux-x64' },
	'win32-x64': {
		target: 'bun-windows-x64-baseline' as Bun.Build.CompileTarget,
		outfile: 'dist/openlayer-win32-x64.exe',
	},
} as const

type TargetKey = keyof typeof TARGETS

const { values } = parseArgs({
	options: {
		target: { type: 'string' },
		all: { type: 'boolean', default: false },
	},
})

// This binary embeds the daemon, so it bakes the daemon's origin macros too — and it does so
// without running apps/openlayer-daemon/build.ts, which is where those are otherwise enforced.
// A release (BUILD_TYPE set) must carry all of them; a bare local build stays unguarded.
if (process.env.BUILD_TYPE) {
	for (const key of ['OPENLAYER_DAEMON_API_ORIGIN', 'OPENLAYER_DAEMON_SYNC_ORIGIN', 'OPENLAYER_DAEMON_APP_ORIGIN']) {
		if (!process.env[key]) throw new Error(`Missing ${key} passed to build`)
	}
}

async function buildTarget(key: string, config: { target: Bun.Build.CompileTarget; outfile: string }) {
	console.error(`Building ${key}...`)
	const result = await Bun.build({
		entrypoints: ['./src/index.ts'],
		compile: { target: config.target, outfile: config.outfile },
		plugins: [embedPhotonWasmPlugin],
	})
	if (!result.success) {
		console.error(`Build failed for ${key}:`, result.logs)
		process.exit(1)
	}
	console.error(`Built ${key} -> ${config.outfile}`)
}

if (values.all) {
	await Promise.all(Object.entries(TARGETS).map(([key, config]) => buildTarget(key, config)))
} else if (values.target) {
	const key = values.target as TargetKey
	if (!(key in TARGETS)) {
		console.error(`Unknown target: ${key}`)
		console.error(`Available targets: ${Object.keys(TARGETS).join(', ')}`)
		process.exit(1)
	}
	await buildTarget(key, TARGETS[key])
} else {
	const platform = process.platform
	const arch = process.arch
	const key = `${platform}-${arch === 'arm64' ? 'arm64' : 'x64'}` as TargetKey
	if (key in TARGETS) {
		await buildTarget(key, TARGETS[key])
	} else {
		console.error(`No target configured for ${platform}-${arch}`)
		process.exit(1)
	}
}
