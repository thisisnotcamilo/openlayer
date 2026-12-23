#!/usr/bin/env bun
// Runs a pinned Vale release so every machine lints the docs with the same binary. It downloads the
// release once into node_modules/.cache and refuses an archive whose sha256 does not match.

import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const VERSION = '3.29.0'
const ARCHIVES: Record<string, { name: string; sha256: string }> = {
	'darwin-arm64': {
		name: `vale_${VERSION}_macOS_arm64.tar.gz`,
		sha256: '62b0eb911aa9255ad4520afa5284d0b8a27f11eea5ffe40390a1eaaca9baab73',
	},
	'darwin-x64': {
		name: `vale_${VERSION}_macOS_64-bit.tar.gz`,
		sha256: '5c983d634074ea0a7a9b40e6450dff1035f2b406a3f79b130ec4cddd8ff14675',
	},
	'linux-arm64': {
		name: `vale_${VERSION}_Linux_arm64.tar.gz`,
		sha256: 'ffff63b3aaf97ca3c7e0a0c5226a8ddf7c21f21f1695e40461b0037d2189ba74',
	},
	'linux-x64': {
		name: `vale_${VERSION}_Linux_64-bit.tar.gz`,
		sha256: '00356ae1bacd1160aa415664f3ed0d34ce9ef5319c61d31123a97366ea1a2f64',
	},
}

const repoRoot = resolve(import.meta.dir, '..')
const cacheDir = join(repoRoot, 'node_modules', '.cache', 'vale', VERSION)
const binary = join(cacheDir, 'vale')

async function install(): Promise<void> {
	const archive = ARCHIVES[`${process.platform}-${process.arch}`]
	if (!archive) throw new Error(`run-vale: no Vale ${VERSION} build for ${process.platform}-${process.arch}`)
	const url = `https://github.com/errata-ai/vale/releases/download/v${VERSION}/${archive.name}`
	const response = await fetch(url)
	if (!response.ok) throw new Error(`run-vale: could not download ${url}: HTTP ${response.status}`)
	const bytes = new Uint8Array(await response.arrayBuffer())
	const digest = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
	if (digest !== archive.sha256)
		throw new Error(`run-vale: ${archive.name} has sha256 ${digest}, expected ${archive.sha256}`)
	mkdirSync(cacheDir, { recursive: true })
	const tar = Bun.spawnSync(['tar', '-xzf', '-', '-C', cacheDir, 'vale'], { stdin: bytes })
	if (tar.exitCode !== 0) throw new Error(`run-vale: could not unpack ${archive.name}: ${tar.stderr.toString()}`)
}

// Vale exits 0 for a path that does not exist, so a renamed docs folder would go unchecked.
const missing = process.argv.slice(2).filter((argument) => !argument.startsWith('-') && !existsSync(join(repoRoot, argument)))
if (missing.length > 0) {
	console.error(`run-vale: no such file or folder: ${missing.join(', ')}`)
	process.exit(1)
}

if (!existsSync(binary)) await install()
const vale = Bun.spawnSync([binary, ...process.argv.slice(2)], {
	cwd: repoRoot,
	stdio: ['inherit', 'inherit', 'inherit'],
})
process.exit(vale.exitCode ?? 1)
