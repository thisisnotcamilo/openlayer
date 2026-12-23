import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test, vi } from 'vitest'

const lockScript = join(import.meta.dirname, 'heavy-lock.sh')

function run(command: string, env: NodeJS.ProcessEnv): Promise<void> {
	return new Promise((resolve) => {
		const child = spawn('sh', [lockScript, 'sh', '-c', command], { env: { ...process.env, ...env } })
		child.on('exit', () => resolve())
	})
}

describe('heavy-lock.sh', () => {
	test('a second heavy command waits until the first one exits', async () => {
		const directory = mkdtempSync(join(tmpdir(), 'heavy-lock-'))
		const log = join(directory, 'log')
		const env = { TMPDIR: directory, LOG: log, OPENLAYER_HEAVY_LOCK_HELD: '' }
		const first = run('echo first starts >> "$LOG"; sleep 1; echo first ends >> "$LOG"', env)
		await vi.waitFor(() => expect(existsSync(log)).toBe(true), 5000)
		await Promise.all([first, run('echo second runs >> "$LOG"', env)])
		expect(readFileSync(log, 'utf8')).toBe('first starts\nfirst ends\nsecond runs\n')
	})

	test('a nested call inside a locked command runs instead of deadlocking', async () => {
		const env = { TMPDIR: mkdtempSync(join(tmpdir(), 'heavy-lock-')), OPENLAYER_HEAVY_LOCK_HELD: '' }
		const started = Date.now()
		await run(`sh ${lockScript} true`, env)
		expect(Date.now() - started).toBeLessThan(5000)
	})
})
