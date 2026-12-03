import { readLaunchCredential, readLaunchToken } from '@openlayer/openlayer-daemon/src/lib/launch-credential'

import { signedInApiClient } from '../auth'
import { getHostId } from '../lib/host-id'
import type { EnvironmentConfig, EnvironmentName } from '../lib/macros'
import { createUnauthenticatedApiORPCClient } from '../orpc/client'

/** Every local user can read a process's arguments, so a launch token arrives on stdin or as a systemd credential. */
export function launchTokenHelp(subcommand: 'launch' | 'credential'): string {
	return `
Instead of the saved login, hand over a launch token on stdin:
  printf '%s\\n' <TOKEN> | OPENLAYER_LAUNCH_TOKEN_STDIN=1 openlayer daemon ${subcommand}
or as the systemd credential launch-token (LoadCredential=launch-token:<file>).`
}

const SAVED_LOGIN_DAEMON_LIFETIME = 'The daemon stops when this login signs out. Launch it again after you sign in.'
const LAUNCH_TOKEN_DAEMON_LIFETIME = 'The daemon stops when the login that created this launch token signs out.'

async function obtainDaemonCredential(
	envName: EnvironmentName,
	envConfig: EnvironmentConfig,
	report: (line: string) => void,
): Promise<string> {
	const launchToken = await readLaunchToken()
	if (launchToken) {
		const hostId = await getHostId()
		report('Exchanging launch token for daemon credentials...')
		const unauthClient = createUnauthenticatedApiORPCClient(envConfig.apiOrigin)
		const { token } = await unauthClient.auth.daemon.token.exchange({ launchToken, hostId })
		report('Daemon token obtained via launch token exchange.')
		report(LAUNCH_TOKEN_DAEMON_LIFETIME)
		return token
	}
	const apiClient = await signedInApiClient(envName, envConfig.apiOrigin)
	const hostId = await getHostId()
	report('Exchanging the saved login for daemon credentials...')
	const { token } = await apiClient.auth.daemon.token.create({ hostId })
	report('Daemon token obtained.')
	report(SAVED_LOGIN_DAEMON_LIFETIME)
	return token
}

export async function daemonCredentialCommand(envName: EnvironmentName, envConfig: EnvironmentConfig): Promise<void> {
	try {
		const token = await obtainDaemonCredential(envName, envConfig, console.error)
		process.stdout.write(`${token}\n`)
	} catch (error) {
		console.error(`Failed to get a daemon credential: ${error instanceof Error ? error.message : String(error)}`)
		process.exit(1)
	}
}

export async function daemonLaunchCommand(envName: EnvironmentName, envConfig: EnvironmentConfig): Promise<void> {
	try {
		// No credential or launch token comes from argv: every local user can read /proc/<pid>/cmdline.
		const providedToken = await readLaunchCredential('OPENLAYER_DAEMON_TOKEN')
		if (providedToken) console.log('Using provided daemon token.')
		const daemonToken = providedToken ?? (await obtainDaemonCredential(envName, envConfig, console.log))

		// When launched via CLI, always log to stdout so operators can see daemon output.
		// The daemon logger only adds a stdout transport when LOG_LEVEL is set.
		if (!process.env.LOG_LEVEL) {
			process.env.LOG_LEVEL = 'info'
		}
		// The CLI supports several environments from one binary. Set the selected origins before
		// loading the embedded daemon: artifact hooks and commit attribution link through the app origin.
		process.env.OPENLAYER_APP_ORIGIN = envConfig.appOrigin

		console.log('Starting daemon...')
		const { startManagedDaemon } = await import('@openlayer/openlayer-daemon/start')
		const result = await startManagedDaemon({
			token: daemonToken,
			apiOrigin: envConfig.apiOrigin,
			syncOrigin: envConfig.syncOrigin,
			stage: envName,
			generationId: null,
			expectedIdentity: null,
			distribution: 'cli',
		})

		if (result.type === 'daemon_already_running') {
			console.log(result.message)
		}
	} catch (error) {
		console.error(`Failed to launch daemon: ${error instanceof Error ? error.message : String(error)}`)
		process.exit(1)
	}
}
