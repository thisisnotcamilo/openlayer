import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

import { afterEach, describe, expect, it } from 'vitest'

import {
	LAUNCH_TOKEN_CREDENTIAL_NAME,
	SYSTEMD_CREDENTIAL_NAME,
	readLaunchCredential,
	readLaunchToken,
} from '@/lib/launch-credential'

const childFixture = join(import.meta.dirname, '..', 'fixtures', 'credential-environment-child.ts')
const credential = 'olh_launcher-identity.launcher-secret'
const credentialVariables = [
	'DAEMON_IDENTITY',
	'OPENLAYER_DAEMON_TOKEN',
	'OPENLAYER_DAEMON_EXPECTED_IDENTITY',
	'OPENLAYER_DAEMON_CREDENTIAL_STDIN',
	'OPENLAYER_LAUNCH_TOKEN_STDIN',
	'OPENLAYER_PAT',
	'CREDENTIALS_DIRECTORY',
]
const temporaryDirectories: string[] = []

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
	)
})

const temporaryDirectory = async () => {
	const directory = await mkdtemp(join(tmpdir(), 'launch-credential-'))
	temporaryDirectories.push(directory)
	return directory
}

const systemdCredentialsDirectory = async (contents: string) => {
	const directory = await temporaryDirectory()
	await writeFile(join(directory, SYSTEMD_CREDENTIAL_NAME), contents)
	return directory
}

const variableNames = (environmentDump: string) =>
	environmentDump
		.split('\n')
		.filter((line) => line.includes('='))
		.map((line) => line.slice(0, line.indexOf('=')))

describe('reading the credential a launcher hands the daemon', () => {
	it('prefers the systemd credential over stdin and the variable', async () => {
		// Given a systemd unit that loads the credential, in an environment that also names the others
		const environment = {
			CREDENTIALS_DIRECTORY: await systemdCredentialsDirectory(`${credential}\n`),
			OPENLAYER_DAEMON_CREDENTIAL_STDIN: '1',
			DAEMON_IDENTITY: 'olh_stale.variable',
		}

		// When the daemon reads its credential
		const read = await readLaunchCredential('DAEMON_IDENTITY', environment, Readable.from(['olh_stale.stdin']))

		// Then it is the systemd credential without the trailing newline
		expect(read).toBe(credential)
	})

	it('refuses an empty systemd credential', async () => {
		// Given a unit that loads an empty file, as a failed `openlayer daemon credential > file` leaves behind
		const environment = {
			CREDENTIALS_DIRECTORY: await systemdCredentialsDirectory('\n'),
			DAEMON_IDENTITY: credential,
		}

		// When the daemon reads its credential, then it fails instead of falling back
		await expect(readLaunchCredential('DAEMON_IDENTITY', environment)).rejects.toThrow('daemon-credential is empty')
	})

	it('falls back to the variable when the systemd unit loads other credentials only', async () => {
		// Given a credentials directory without the daemon credential
		const environment = { CREDENTIALS_DIRECTORY: await temporaryDirectory(), OPENLAYER_DAEMON_TOKEN: credential }

		// When the CLI reads its credential, then it is the variable's
		expect(await readLaunchCredential('OPENLAYER_DAEMON_TOKEN', environment)).toBe(credential)
	})

	it('reads stdin when the launcher pipes the credential there', async () => {
		// Given the desktop app's handover: the flag set and the credential on stdin
		const environment = { OPENLAYER_DAEMON_CREDENTIAL_STDIN: '1' }

		// When the daemon reads its credential, then it is the piped one
		expect(await readLaunchCredential('DAEMON_IDENTITY', environment, Readable.from([`${credential}\n`]))).toBe(
			credential,
		)
	})

	it('reports no credential when the launcher handed none over', async () => {
		expect(await readLaunchCredential('DAEMON_IDENTITY', {})).toBeNull()
		expect(await readLaunchCredential('DAEMON_IDENTITY', { DAEMON_IDENTITY: '' })).toBeNull()
	})
})

describe('reading the launch token a launcher hands the CLI', () => {
	const launchToken = 'oll_launch-token-secret'

	it('reads the token piped on stdin, and only when the switch says so', async () => {
		// Given the copied start command: the token piped on stdin with OPENLAYER_LAUNCH_TOKEN_STDIN=1
		// When the CLI reads its launch token, then it is the piped one; without the switch stdin is left alone
		expect(await readLaunchToken({ OPENLAYER_LAUNCH_TOKEN_STDIN: '1' }, Readable.from([`${launchToken}\n`]))).toBe(
			launchToken,
		)
		expect(await readLaunchToken({}, Readable.from([`${launchToken}\n`]))).toBeNull()
	})

	it('reads the systemd credential launch-token, apart from the daemon credential', async () => {
		// Given a unit that loads a launch token and the daemon credential side by side
		const directory = await temporaryDirectory()
		await writeFile(join(directory, LAUNCH_TOKEN_CREDENTIAL_NAME), `${launchToken}\n`)
		await writeFile(join(directory, SYSTEMD_CREDENTIAL_NAME), `${credential}\n`)

		// When the CLI reads each, then each comes from its own file
		expect(await readLaunchToken({ CREDENTIALS_DIRECTORY: directory })).toBe(launchToken)
		expect(await readLaunchCredential('OPENLAYER_DAEMON_TOKEN', { CREDENTIALS_DIRECTORY: directory })).toBe(
			credential,
		)
	})
})

describe('the environment of processes the daemon starts', () => {
	const launchers = [
		{
			name: 'systemd with LoadCredential=',
			environment: async (): Promise<Record<string, string>> => ({
				CREDENTIALS_DIRECTORY: await systemdCredentialsDirectory(credential),
			}),
			stdin: undefined,
		},
		{
			name: 'the desktop app piping the credential on stdin',
			environment: async (): Promise<Record<string, string>> => ({ OPENLAYER_DAEMON_CREDENTIAL_STDIN: '1' }),
			stdin: `${credential}\n`,
		},
		{
			name: 'a developer setting DAEMON_IDENTITY',
			environment: async (): Promise<Record<string, string>> => ({ DAEMON_IDENTITY: credential }),
			stdin: undefined,
		},
	]

	it.each(launchers)('holds no credential variable for a setup command or an agent under $name', async (launcher) => {
		// Given a daemon process (Bun, as in production) whose environment carries every credential
		// variable besides the one its launcher used, and a control variable children should inherit
		const outputDirectory = await temporaryDirectory()
		const fakeClaudeExecutable = join(outputDirectory, 'claude')
		await writeFile(fakeClaudeExecutable, `#!/bin/sh\nenv > '${join(outputDirectory, 'agent.env')}'\n`)
		await chmod(fakeClaudeExecutable, 0o755)
		await mkdir(join(outputDirectory, 'home'))
		const daemonEnvironment = {
			...process.env,
			HOME: join(outputDirectory, 'home'),
			LOG_BASE: join(outputDirectory, 'logs'),
			LOG_LEVEL: '',
			DAEMON_IDENTITY: 'olh_inherited.identity',
			OPENLAYER_DAEMON_TOKEN: 'olh_inherited.token',
			OPENLAYER_DAEMON_EXPECTED_IDENTITY: '{"userId":"u","hostId":"h"}',
			OPENLAYER_PAT: 'olp_inherited.pat',
			OPENLAYER_CHILD_ENVIRONMENT_CONTROL: 'inherited',
			...(await launcher.environment()),
		}

		// When the daemon reads its credential, then starts a setup command and a Claude agent
		const child = spawn('bun', [childFixture, outputDirectory, fakeClaudeExecutable], {
			cwd: join(import.meta.dirname, '..', '..'),
			env: daemonEnvironment,
			stdio: ['pipe', 'pipe', 'pipe'],
		})
		child.stdin.end(launcher.stdin ?? '')
		let stdout = ''
		let stderr = ''
		child.stdout.on('data', (chunk: Buffer) => {
			stdout += chunk.toString()
		})
		child.stderr.on('data', (chunk: Buffer) => {
			stderr += chunk.toString()
		})
		const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve))
		expect(exitCode, stderr).toBe(0)

		// Then it read the launcher's credential, and neither child saw a credential variable
		expect(JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}')).toEqual({ credential })
		for (const dump of ['setup-command.env', 'agent.env']) {
			const names = variableNames(await readFile(join(outputDirectory, dump), 'utf8'))
			expect(names, dump).toContain('OPENLAYER_CHILD_ENVIRONMENT_CONTROL')
			expect(
				names.filter((name) => credentialVariables.includes(name)),
				dump,
			).toEqual([])
		}
	})
})
