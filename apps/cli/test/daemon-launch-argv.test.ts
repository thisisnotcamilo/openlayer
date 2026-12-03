import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const runCli = (args: ReadonlyArray<string>) => {
	const home = mkdtempSync(join(tmpdir(), 'openlayer-cli-argv-'))
	try {
		return spawnSync('bun', [join(import.meta.dirname, '../src/index.ts'), ...args], {
			env: { ...process.env, HOME: home },
			encoding: 'utf8',
			timeout: 20_000,
			killSignal: 'SIGKILL',
		})
	} finally {
		rmSync(home, { recursive: true, force: true })
	}
}

describe('daemon launch command line', () => {
	// Given a secret that starts a daemon, when an operator passes it as an option, then the CLI refuses
	// the option before it uses the secret, because every local user can read a process's arguments.
	it.each([
		['launch', '--token', 'olh_argv_test'],
		['launch', '--launch-token', 'oll_argv_test'],
		['credential', '--launch-token', 'oll_argv_test'],
	])(
		'refuses daemon %s %s',
		(command, option, secret) => {
			const result = runCli(['daemon', command, '--local', option, secret])

			expect(result.signal).toBeNull()
			expect(result.status).not.toBe(0)
			expect(result.stderr).toContain(`unknown option '${option}'`)
		},
		30_000,
	)
})
