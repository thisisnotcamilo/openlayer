// Enable system CA certificates for self-signed TLS (e.g. Electric proxy)
process.env.NODE_USE_SYSTEM_CA ??= '1'

import 'zod/compile'
import { createCodelayerCommand } from '@humanlayer/codelayer'
import { Command } from 'commander'

import { registerApiCommand } from './api'
import { registerAgentsAuthCommands, registerFoldAuthCommands } from './commands/agents-auth'
import { daemonCredentialCommand, daemonLaunchCommand, launchTokenHelp } from './commands/daemon-launch'
import { loginCommand } from './commands/login'
import { logoutCommand } from './commands/logout'
import { BUILD_VERSION, type EnvironmentName, resolveEnvironmentConfig } from './lib/macros'

const program = new Command()
	.name('openlayer')
	.description('Manage openlayer daemons and authentication')
	.version(BUILD_VERSION, '-v, --version', 'Display CLI version')
	.option('--local', 'Use local environment (localhost services)')

function getEnv(): EnvironmentName {
	return program.opts<{ local?: boolean }>().local ? 'local' : 'prod'
}

program
	.command('login')
	.alias('auth')
	.description('Sign in through this openlayer instance: approve a device code in the browser')
	.action(async () => {
		const envName = getEnv()
		process.exit(await loginCommand(envName, resolveEnvironmentConfig(envName)))
	})

program
	.command('logout')
	.description('Sign out: end the session and clear the saved login. Daemons launched from it stop.')
	.action(async () => {
		const envName = getEnv()
		process.exit(await logoutCommand(envName, resolveEnvironmentConfig(envName)))
	})

const daemon = program.command('daemon').description('Manage openlayer daemons')

daemon
	.command('launch')
	.description(
		'Launch the daemon in the foreground with the saved login or a launch token. It stops when that login signs out.',
	)
	.addHelpText('after', launchTokenHelp('launch'))
	.action(() => {
		const envName = getEnv()
		const envConfig = resolveEnvironmentConfig(envName)
		return daemonLaunchCommand(envName, envConfig)
	})

daemon
	.command('credential')
	.description(
		'Print a daemon credential for this host, for a systemd unit to load with LoadCredential=. It stops working when the login that minted it signs out.',
	)
	.addHelpText('after', launchTokenHelp('credential'))
	.action(() => {
		const envName = getEnv()
		const envConfig = resolveEnvironmentConfig(envName)
		return daemonCredentialCommand(envName, envConfig)
	})

registerApiCommand(program, getEnv)

const agents = program.command('agents').description('Manage AI agents and providers')
registerAgentsAuthCommands(agents)
registerFoldAuthCommands(program)

program.addCommand(createCodelayerCommand())

// The api actions are async, so only parseAsync sees their errors; uncaught, Bun prints them with a source excerpt.
program.parseAsync(process.argv).catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error))
	process.exitCode = 1
})
