#!/usr/bin/env bun
// Bundles the MCP server and the CLI with the @openlayer/session-sdk-* packages into dist/, which
// the repo commits: a marketplace install copies only this folder, so it has no workspace packages.
// `--check` builds to a temporary folder and fails when the committed dist/ differs.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { channelsDefine } from '@openlayer/session-sdk-base'

const pluginRoot = join(import.meta.dir, '..')
const committed = join(pluginRoot, 'dist')
const check = process.argv.includes('--check')
const outdir = check ? mkdtempSync(join(tmpdir(), 'claude-code-plugin-dist-')) : committed

if (!check) rmSync(committed, { recursive: true, force: true })
const result = await Bun.build({
	entrypoints: [join(pluginRoot, 'src/server.ts'), join(pluginRoot, 'src/cli.ts')],
	outdir,
	target: 'node',
	// The public bundle knows no instance: users point it at theirs with OPENLAYER_API_URL and friends.
	define: channelsDefine(''),
})
if (!result.success) {
	for (const log of result.logs) console.error(log)
	process.exit(1)
}

if (check) {
	const names = (dir: string) => readdirSync(dir).sort()
	const stale =
		names(outdir).join() !== names(committed).join() ||
		names(outdir).some((name) => !readFileSync(join(outdir, name)).equals(readFileSync(join(committed, name))))
	rmSync(outdir, { recursive: true, force: true })
	if (stale) {
		console.error(
			'apps/openlayer-claude-code-plugin/dist is stale: run `bun run --cwd apps/openlayer-claude-code-plugin build`',
		)
		process.exit(1)
	}
	console.log('claude-code-plugin dist: up to date')
}
