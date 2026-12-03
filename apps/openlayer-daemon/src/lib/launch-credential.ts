import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'

export const SYSTEMD_CREDENTIAL_NAME = 'daemon-credential'
export const LAUNCH_TOKEN_CREDENTIAL_NAME = 'launch-token'

// Removed before the daemon starts any process, so agents, setup commands and login helpers never inherit them.
const CREDENTIAL_ENVIRONMENT_VARIABLES = [
	'DAEMON_IDENTITY',
	'OPENLAYER_DAEMON_TOKEN',
	'OPENLAYER_DAEMON_EXPECTED_IDENTITY',
	'OPENLAYER_DAEMON_CREDENTIAL_STDIN',
	'OPENLAYER_LAUNCH_TOKEN_STDIN',
	'OPENLAYER_PAT',
	'CREDENTIALS_DIRECTORY',
] as const

const readFileIfPresent = (path: string): Promise<string | undefined> =>
	readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
		if (error.code === 'ENOENT') return undefined
		throw error
	})

// Secrets never travel on the command line, which every local user can read.
async function readHandedOver(
	channels: { readonly credentialName: string; readonly stdinSwitch: string; readonly variable?: string },
	environment: NodeJS.ProcessEnv,
	stdin: NodeJS.ReadableStream,
): Promise<string | null> {
	const directory = environment.CREDENTIALS_DIRECTORY
	const systemdCredential =
		directory === undefined ? undefined : await readFileIfPresent(join(directory, channels.credentialName))
	if (systemdCredential !== undefined) {
		const credential = systemdCredential.trim()
		if (credential === '') throw new Error(`The systemd credential ${channels.credentialName} is empty`)
		return credential
	}
	const handedOver =
		environment[channels.stdinSwitch] === '1'
			? await text(stdin)
			: channels.variable && environment[channels.variable]
	return handedOver?.trim() || null
}

export function readLaunchCredential(
	variable: 'DAEMON_IDENTITY' | 'OPENLAYER_DAEMON_TOKEN',
	environment: NodeJS.ProcessEnv = process.env,
	stdin: NodeJS.ReadableStream = process.stdin,
): Promise<string | null> {
	return readHandedOver(
		{ credentialName: SYSTEMD_CREDENTIAL_NAME, stdinSwitch: 'OPENLAYER_DAEMON_CREDENTIAL_STDIN', variable },
		environment,
		stdin,
	)
}

// No variable channel: a single-use token has no reason to outlive the exchange.
export function readLaunchToken(
	environment: NodeJS.ProcessEnv = process.env,
	stdin: NodeJS.ReadableStream = process.stdin,
): Promise<string | null> {
	return readHandedOver(
		{ credentialName: LAUNCH_TOKEN_CREDENTIAL_NAME, stdinSwitch: 'OPENLAYER_LAUNCH_TOKEN_STDIN' },
		environment,
		stdin,
	)
}

// A child sees the removal only when its spawn builds the env from process.env: Bun hands a child
// spawned without an env option the environment the daemon started with.
export function removeCredentialEnvironment(): void {
	for (const name of CREDENTIAL_ENVIRONMENT_VARIABLES) Reflect.deleteProperty(process.env, name)
}
