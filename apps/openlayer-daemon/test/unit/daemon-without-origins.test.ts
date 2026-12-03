import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, test } from 'vitest'

const homes: string[] = []

afterEach(async () => {
	await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})

test('a daemon started with no server origins exits and names what is missing', async () => {
	// Given a daemon process with no origin variables, as when started by hand
	const home = await mkdtemp(join(tmpdir(), 'openlayer-no-origins-'))
	homes.push(home)
	const environment = Object.fromEntries(
		Object.entries(process.env).filter(([name]) => !/^OPENLAYER_.*ORIGIN$/.test(name)),
	)

	// When it starts
	const daemonRoot = join(import.meta.dirname, '..', '..')
	const child = spawn('bun', [join(daemonRoot, 'src', 'daemon.ts')], {
		cwd: daemonRoot,
		env: { ...environment, HOME: home, OPENLAYER_STATE_DIR: join(home, 'state'), LOG_BASE: join(home, 'logs') },
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	let stderr = ''
	child.stderr.on('data', (chunk: Buffer) => {
		stderr += chunk.toString()
	})
	const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve))

	// Then it refuses to guess a server
	expect(exitCode, stderr).toBe(1)
	expect(stderr).toContain('No server origins were provided')
})
