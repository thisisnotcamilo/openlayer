import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const apiRoot = join(import.meta.dirname, '../..')
let workDirectory: string

// Node is what runs openlayer-admin in the API image, so the test builds the entry the way the image does
// and runs it under Node rather than under the test runner's Bun.
beforeAll(() => {
	workDirectory = mkdtempSync(join(tmpdir(), 'openlayer-admin-output-'))
	execFileSync(
		'bun',
		[
			'build',
			'./src/openlayer-admin.ts',
			'--outdir',
			workDirectory,
			'--target',
			'node',
			'--format',
			'esm',
			'--entry-naming',
			'[name].mjs',
		],
		{ cwd: apiRoot, stdio: 'ignore' },
	)
}, 60_000)

afterAll(() => rmSync(workDirectory, { recursive: true, force: true }))

const runThroughShell = (script: string, args: ReadonlyArray<string>) =>
	new Promise<string>((resolve, reject) => {
		const child = spawn('sh', ['-c', script, ...args], {
			env: {
				...process.env,
				DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/unused',
			},
		})
		let stdout = ''
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
		child.on('error', reject)
		child.on('close', () => resolve(stdout))
	})

describe('openlayer-admin failure output', () => {
	// Given a make-admin refusal that quotes an address far longer than a pipe's 64 KiB buffer holds,
	// when openlayer-admin prints it into a pipe whose reader waits a second before reading,
	// then the reader gets the whole refusal and the exit code is still 1.
	it('delivers a long refusal through a slow pipe and exits 1', async () => {
		const longAddress = `${'a'.repeat(100_000)}-end-of-address`

		const output = await runThroughShell(
			'{ node "$0/openlayer-admin.mjs" make-admin "$1" 2>&1; echo "exit=$?"; } | (sleep 1; cat)',
			[workDirectory, longAddress],
		)

		expect(output).toContain('-end-of-address" is not an email address.')
		expect(output.trimEnd().endsWith('exit=1')).toBe(true)
	}, 30_000)
})
