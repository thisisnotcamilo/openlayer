import { rmSync } from 'node:fs'

import { embedPhotonWasmPlugin } from '../../scripts/bun-build-plugins/embed-photon-wasm'

const BUILD_TYPE = process.env.BUILD_TYPE

if (!BUILD_TYPE) throw new Error('Missing BUILD_TYPE passed to build.ts')

// Bun 1.4 `compile` leaves its ~90 MB temp executable in the cwd after every build (and
// after interrupted ones), and .gitignore hides it, so they pile up unnoticed.
const removeCompileLeftovers = () => {
	for (const leftover of new Bun.Glob('.*.bun-build').scanSync({ dot: true })) rmSync(leftover)
}
removeCompileLeftovers()

const result = await Bun.build({
	entrypoints: ['src/daemon.ts'],
	target: 'bun',
	sourcemap: 'linked',
	plugins: [embedPhotonWasmPlugin],
	compile: {
		outfile: `dist/daemon`,
	},
})
removeCompileLeftovers()

if (!result.success) {
	console.error('Build failed:', result.logs)
	process.exit(1)
}
