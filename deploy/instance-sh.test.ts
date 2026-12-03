import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const instanceSh = join(import.meta.dir, 'host/instance.sh')
const directories: string[] = []
afterEach(() => directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true })))

function run(instanceEnv: string, script: string) {
	const directory = mkdtempSync(join(tmpdir(), 'instance-sh-'))
	directories.push(directory)
	const file = join(directory, 'instance.env')
	writeFileSync(file, instanceEnv)
	const result = Bun.spawnSync(['bash', '-c', `set -euo pipefail; . '${instanceSh}'; ${script}`], {
		env: { PATH: process.env.PATH ?? '', OPENLAYER_INSTANCE_ENV: file },
	})
	return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}

const core = `OPENLAYER_HOSTNAME=openlayer.example.org
OPENLAYER_AUTH_PORT=8443
OPENLAYER_API_ORIGIN_PORT=8445
OPENLAYER_SYNC_ORIGIN_PORT=8446
OPENLAYER_S3_ORIGIN_PORT=8447
OPENLAYER_BUILD_ROOT=/srv/build
`

describe('instance.sh', () => {
	test('an LXD-era file without OPENLAYER_TLS keeps tailscale', () => {
		// Given an instance file written before OPENLAYER_TLS existed
		const { code, stdout } = run(core, 'instance_origins_env')
		// Then its origins say tailscale and keep one port per origin
		expect(code).toBe(0)
		expect(stdout).toContain('OPENLAYER_TLS=tailscale\n')
		expect(stdout).toContain('OPENLAYER_API_ORIGIN=https://${OPENLAYER_HOSTNAME}:${OPENLAYER_API_ORIGIN_PORT}\n')
		expect(stdout).toContain('OPENLAYER_API_ORIGIN_PORT=8445\n')
	})

	test('rejects an unknown TLS mode', () => {
		// Given a typo in OPENLAYER_TLS, then loading fails and names both modes
		const { code, stderr } = run(`${core}OPENLAYER_TLS=acme\n`, 'true')
		expect(code).toBe(1)
		expect(stderr).toContain('OPENLAYER_TLS is tailscale or acme-dns, not acme')
	})

	test('a remote build needs the clone path on the build machine', () => {
		// Given a build host without OPENLAYER_BUILD_REPO, then loading fails on that key
		const { code, stderr } = run(`${core}OPENLAYER_BUILD_HOST=builder\n`, 'true')
		expect(code).toBe(1)
		expect(stderr).toContain('set OPENLAYER_BUILD_REPO')
	})

	test('a required value cannot be left out', () => {
		// Given a file without the hostname, then loading fails on that key
		const { code, stderr } = run(core.replace('OPENLAYER_HOSTNAME=openlayer.example.org\n', ''), 'true')
		expect(code).toBe(1)
		expect(stderr).toContain('set OPENLAYER_HOSTNAME')
	})

	test('a single-host file needs no build root', () => {
		// Given a file without the build root, then loading succeeds, and the LXD host scripts still require it
		const file = core.replace('OPENLAYER_BUILD_ROOT=/srv/build\n', '')
		expect(run(file, 'instance_origins_env').code).toBe(0)
		expect(run(`${file}OPENLAYER_VM=openlayer\n`, 'instance_require_lxd_host').stderr).toContain(
			'set OPENLAYER_BUILD_ROOT',
		)
	})

	test('LXD host scripts refuse an SSH-reached VM', () => {
		// Given a VM reached over SSH, then the LXD host requirement fails before any lxc call
		const { code, stderr } = run(`${core}OPENLAYER_VM_SSH=admin@vm\n`, 'instance_require_lxd_host')
		expect(code).toBe(1)
		expect(stderr).toContain('OPENLAYER_VM_SSH is set')
	})

	test('LXD host scripts refuse a remote build', () => {
		// Given an LXD instance that builds elsewhere, then the requirement fails, because the drill loads local images
		const { code, stderr } = run(
			`${core}OPENLAYER_BUILD_HOST=builder\nOPENLAYER_BUILD_REPO=/srv/repo\n`,
			'instance_require_lxd_host',
		)
		expect(code).toBe(1)
		expect(stderr).toContain('leave OPENLAYER_BUILD_HOST empty')
	})

	test('LXD host scripts need the LXD values', () => {
		// Given an LXD instance without its host values, then the requirement names the first missing one
		const { code, stderr } = run(`${core}OPENLAYER_VM=openlayer\n`, 'instance_require_lxd_host')
		expect(code).toBe(1)
		expect(stderr).toContain('set OPENLAYER_HOST_TAILNET_NAME')
	})
})
