import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

const lockScript = join(import.meta.dirname, 'heavy-lock.sh')

function run(command: string, env: NodeJS.ProcessEnv): Promise<number> {
	return new Promise((resolve) => {
		const child = spawn('sh', [lockScript, 'sh', '-c', command], { env: { ...process.env, ...env } })
		child.on('exit', () => resolve(Date.now()))
	})
}

describe('heavy-lock.sh', () => {
	test('a second heavy command waits until the first one exits', async () => {
		const env = { TMPDIR: mkdtempSync(join(tmpdir(), 'heavy-lock-')), OPENLAYER_HEAVY_LOCK_HELD: '' }
		const started = Date.now()
		const first = run('sleep 1', env)
		await new Promise((resolve) => setTimeout(resolve, 200))
		const second = run('true', env)
		const [firstEnd, secondEnd] = await Promise.all([first, second])
		expect(secondEnd).toBeGreaterThanOrEqual(firstEnd)
		expect(secondEnd - started).toBeGreaterThanOrEqual(1000)
	})

	test('a nested call inside a locked command runs instead of deadlocking', async () => {
		const env = { TMPDIR: mkdtempSync(join(tmpdir(), 'heavy-lock-')), OPENLAYER_HEAVY_LOCK_HELD: '' }
		const started = Date.now()
		await run(`sh ${lockScript} true`, env)
		expect(Date.now() - started).toBeLessThan(5000)
	})
})
