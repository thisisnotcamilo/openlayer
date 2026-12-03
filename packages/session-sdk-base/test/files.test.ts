import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { withFileLock } from '../src/files.ts'

const filesModule = pathToFileURL(join(import.meta.dirname, '../src/files.ts')).href

/** A process that takes and releases the lock in a loop, and exits within 40 ms, wherever it is then. */
function exitWhileLocking(lockPath: string): Promise<void> {
	const script = `
		const { withFileLock } = await import(process.argv[1])
		setTimeout(() => process.exit(0), Math.random() * 40)
		for (;;) await withFileLock(process.argv[2], async () => {})
	`
	const child = spawn(process.execPath, ['--input-type=module', '--eval', script, filesModule, lockPath], {
		stdio: ['ignore', 'ignore', 'inherit'],
	})
	return new Promise((resolve) => child.on('exit', () => resolve()))
}

test('a holder that exits at any point while taking the lock never blocks the next one', async (t) => {
	// Given a lock that 40 processes in turn took, released, and abandoned by exiting at random moments,
	// as a plugin server does when Claude Code stops it
	const dir = await mkdtemp(join(tmpdir(), 'file-lock-'))
	t.after(() => rm(dir, { recursive: true, force: true }))
	const lockPath = join(dir, 'host-local.json.lock')
	for (let i = 0; i < 40; i++) await exitWhileLocking(lockPath)

	// When this process takes the lock
	const started = Date.now()
	await withFileLock(lockPath, async () => {})

	// Then it gets it at once, not after the 15 s lock timeout, and no file the others left remains
	assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`)
	assert.deepEqual(await readdir(dir), [])
})
