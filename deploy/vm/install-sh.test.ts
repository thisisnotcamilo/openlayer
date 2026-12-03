import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directories: string[] = []
afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })))

/** Runs a copy of install.sh with every system command it calls replaced by a stub that logs its arguments. */
function install(...args: string[]) {
	const root = mkdtempSync(join(tmpdir(), 'install-sh-'))
	directories.push(root)
	const vm = join(root, 'opt/vm')
	const bin = join(root, 'bin')
	const log = join(root, 'calls.log')
	mkdirSync(join(vm, 'systemd'), { recursive: true })
	mkdirSync(bin)
	copyFileSync(join(import.meta.dir, 'install.sh'), join(vm, 'install.sh'))
	for (const script of ['configure-vm.sh', 'generate-env.sh']) writeFileSync(join(vm, script), '')
	for (const command of ['systemctl', 'install', 'openlayer-compose', 'openlayer-init']) {
		writeFileSync(join(bin, command), `#!/bin/sh\necho "${command} $*" >>'${log}'\n`)
		chmodSync(join(bin, command), 0o755)
	}
	const result = Bun.spawnSync(['bash', join(vm, 'install.sh'), ...args], {
		env: { PATH: `${bin}:/usr/bin:/bin` },
	})
	const calls = readFileSync(log, { flag: 'a+' }).toString().trim().split('\n')
	return { code: result.exitCode, stderr: result.stderr.toString(), calls }
}

const writerStarts = (calls: string[]) =>
	calls.filter(
		(call) =>
			call.startsWith('openlayer-init') ||
			/^systemctl (start|restart|reload-or-restart|reload) openlayer/.test(call) ||
			(call.startsWith('openlayer-compose up') && !call.endsWith('up --detach --wait durable-streams garage')),
	)

describe('install.sh', () => {
	test('--migrate-only migrates with every writer stopped and starts only the stores', () => {
		// Given a VM whose stack runs the previous release
		// When the release is installed in migrate-only mode
		const { code, calls } = install('--migrate-only')
		// Then the writers stop before the migration, only durable-streams and garage start, and nothing else does
		expect(code).toBe(0)
		const stop = calls.indexOf('openlayer-compose stop api electric-proxy web electric')
		const migrate = calls.indexOf('openlayer-compose run --rm migrate')
		expect(stop).toBeGreaterThanOrEqual(0)
		expect(migrate).toBeGreaterThan(stop)
		expect(calls).toContain('openlayer-compose up --detach --wait durable-streams garage')
		expect(writerStarts(calls)).toEqual([])
	})

	test('without a flag it starts the whole stack and converges it, as before', () => {
		const { code, calls } = install()
		expect(code).toBe(0)
		expect(calls).toContain('systemctl reload-or-restart openlayer.service')
		expect(calls).toContain('openlayer-init ')
		expect(calls.some((call) => call.startsWith('openlayer-compose stop'))).toBe(false)
	})

	test('an unknown flag changes nothing', () => {
		const { code, stderr, calls } = install('--migrate')
		expect(code).toBe(2)
		expect(stderr).toContain('usage: install.sh [--migrate-only]')
		expect(calls).toEqual([''])
	})
})
