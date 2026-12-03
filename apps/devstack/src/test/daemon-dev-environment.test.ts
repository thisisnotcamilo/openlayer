import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

import daemonPackage from '../../../openlayer-daemon/package.json'

const execute = promisify(execFile)

describe('daemon development environment', () => {
	it('loads root origins and the development daemon credential when launched from the package directory', async () => {
		const root = await mkdtemp(join(tmpdir(), 'daemon-dev-env-'))
		try {
			const packageDirectory = join(root, 'apps', 'openlayer-daemon')
			await mkdir(join(packageDirectory, 'src'), { recursive: true })
			await writeFile(
				join(root, '.env'),
				[
					'OPENLAYER_API_ORIGIN=https://api.fixture.localhost',
					'OPENLAYER_SYNC_ORIGIN=https://sync.fixture.localhost',
					'DAEMON_IDENTITY=olh_fixture-identity.fixture-secret',
				].join('\n'),
			)
			await writeFile(
				join(packageDirectory, 'src', 'daemon.ts'),
				`console.log(JSON.stringify([
					process.env.OPENLAYER_API_ORIGIN,
					process.env.OPENLAYER_SYNC_ORIGIN,
					process.env.DAEMON_IDENTITY,
				]))`,
			)
			// Exercise the real launch command in a synthetic checkout, without watch's persistent process.
			const { stdout } = await execute('sh', ['-c', daemonPackage.scripts.dev.replace('--watch ', '')], {
				cwd: packageDirectory,
				env: { PATH: process.env.PATH },
				timeout: 10_000,
			})
			expect(JSON.parse(stdout.trim())).toEqual([
				'https://api.fixture.localhost',
				'https://sync.fixture.localhost',
				'olh_fixture-identity.fixture-secret',
			])
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})
})
