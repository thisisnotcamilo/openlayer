import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function env(key: string): string | undefined {
	return process.env[key]
}

export function BuildVersionMacro(): string {
	// Use fileURLToPath(import.meta.url) rather than Bun's `import.meta.dir` so this resolves under
	// both the Bun macro build and the Node runtime vitest uses (where `import.meta.dir` is undefined).
	const dir = path.dirname(fileURLToPath(import.meta.url))
	const pkgPath = path.join(dir, '..', '..', '..', 'package.json')
	const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))
	return pkg.version
}

export function ProdApiOriginMacro() {
	return env('PROD_API_ORIGIN')
}

export function ProdSyncOriginMacro() {
	return env('PROD_SYNC_ORIGIN')
}

export function ProdAppOriginMacro() {
	return env('PROD_APP_ORIGIN')
}
