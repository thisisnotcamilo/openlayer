import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import path from 'node:path'

import type { TauriCapabilities } from '@wdio/tauri-service'

type CargoMetadata = {
	target_directory: string
	packages: { name: string; targets: { name: string; kind: string[] }[] }[]
}

const cargoMetadata = JSON.parse(
	execFileSync('cargo', ['metadata', '--format-version', '1', '--no-deps'], {
		cwd: path.resolve(import.meta.dirname, '..'),
		encoding: 'utf8',
	}),
) as CargoMetadata
const executableName = cargoMetadata.packages
	.find((cargoPackage) => cargoPackage.name === 'openlayer-native')
	?.targets.find((target) => target.kind.includes('bin'))?.name
if (!executableName) throw new Error('cargo metadata lists no bin target for openlayer-native')

const { productName, identifier } = JSON.parse(
	readFileSync(path.join(import.meta.dirname, 'tauri.e2e.conf.json'), 'utf8'),
) as { productName: string; identifier: string }

// build:e2e bundles a macOS .app; on Linux build:e2e:linux leaves the bare debug binary.
const application = path.join(
	cargoMetadata.target_directory,
	process.platform === 'darwin'
		? `debug/bundle/macos/${productName}.app/Contents/MacOS/${executableName}`
		: `debug/${executableName}`,
)

const portVariable = 'OPENLAYER_E2E_WEBDRIVER_PORT'

function parseWebDriverPort(value: string): number {
	const port = Number(value)
	if (!/^\d+$/.test(value) || port < 1 || port > 65_535) {
		throw new Error(`${portVariable} must be an integer from 1 to 65535, got "${value}"`)
	}
	return port
}

// Port 0 asks the OS for a free port. Any other port fails here when a process already holds it, and
// the app would otherwise fail to bind while the service sends the session to that process instead.
async function reserveWebDriverPort(requestedPort: number): Promise<number> {
	const server = createServer()
	const port = await new Promise<number>((resolve, reject) =>
		server
			.once('error', reject)
			.listen(requestedPort, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
	).catch(() => null)
	await new Promise((resolve) => server.close(resolve))
	const answer =
		port === null
			? null
			: await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(1_000) }).catch(() => null)
	if (port === null || answer) {
		throw new Error(
			`127.0.0.1:${port ?? requestedPort} is already in use; stop the process on it, or unset ${portVariable} so test:e2e picks a free port, and rerun`,
		)
	}
	return port
}

// tauri-plugin-single-instance keys on the e2e identifier, so a leftover e2e app would take the new
// launch's arguments and the new process would exit before its WebDriver server starts.
function assertNoE2EAppRunning(): void {
	const runningApp = execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' })
		.split('\n')
		.find((line) => line.includes(application))
	if (runningApp) {
		throw new Error(
			`an ${productName} app is already running (pid ${runningApp.trim().split(' ')[0]}); quit it and rerun`,
		)
	}
}

// Each e2e build is ad-hoc signed with a new code hash, so macOS asks on screen before the rebuilt app
// may read a session an earlier build saved, and an unattended run hangs on that dialog. The app uses
// its identifier as the Keychain service, so this touches only e2e sessions.
function deleteSavedE2ESessions(): void {
	if (process.platform !== 'darwin') return deleteSavedE2ESecretServiceItems()
	const itemNotFound = 44
	for (let deleted = 0; deleted < 1_000; deleted++) {
		const result = spawnSync('security', ['delete-generic-password', '-s', identifier], { stdio: 'ignore' })
		if (result.status === itemNotFound) return
		if (result.status !== 0) {
			throw new Error(
				`security delete-generic-password -s ${identifier} exited with ${result.status ?? result.signal}; delete the e2e sessions in Keychain Access or set OPENLAYER_E2E_KEEP_SESSIONS=1, and rerun`,
			)
		}
	}
	throw new Error(`more than 1000 Keychain items for ${identifier}; delete them in Keychain Access and rerun`)
}

// Linux prompts for nothing, but a session left by an earlier run would sign the app in and change
// what the specs see.
function deleteSavedE2ESecretServiceItems(): void {
	const result = spawnSync('secret-tool', ['clear', 'service', identifier], { encoding: 'utf8' })
	// secret-tool exits 1 with no message when nothing matched.
	const nothingToClear = result.status === 1 && result.stderr.trim() === ''
	if (result.error || (result.status !== 0 && !nothingToClear)) {
		throw new Error(
			`secret-tool clear service ${identifier} failed (${result.error?.message ?? result.stderr.trim() ?? `exit ${result.status}`}); install libsecret-tools and run inside a D-Bus session with a Secret Service, or set OPENLAYER_E2E_KEEP_SESSIONS=1, and rerun`,
		)
	}
}

// The launcher evaluates this file before it launches the app, and each worker evaluates it again
// with the launcher's environment while the app holds the port, so only the launcher checks.
// A fresh port per run is the main defense: an e2e app orphaned by an earlier run cannot answer this
// run's commands, and the unauthenticated WebDriver server stays off a well-known port. The check
// catches a port forced by the operator or inherited from a shell.
if (!process.env.WDIO_WORKER_ID) {
	assertNoE2EAppRunning()
	if (process.env.OPENLAYER_E2E_KEEP_SESSIONS !== '1') deleteSavedE2ESessions()
	const requestedPort = process.env[portVariable]
	process.env[portVariable] = String(
		await reserveWebDriverPort(requestedPort === undefined ? 0 : parseWebDriverPort(requestedPort)),
	)
}
const webdriverPort = Number(process.env[portVariable])

const tauriCapabilities: TauriCapabilities = {
	browserName: 'tauri',
	'tauri:options': {
		application,
	},
}

export const config: WebdriverIO.Config = {
	runner: 'local',
	specs: ['./*.e2e.ts'],
	maxInstances: 1,
	capabilities: [tauriCapabilities],
	services: [
		[
			'@wdio/tauri-service',
			// DEVSTACK_ID moves host_id, logs and window state off the operator's ~/.openlayer paths.
			{ driverProvider: 'embedded', embeddedPort: webdriverPort, env: { DEVSTACK_ID: 'e2e' } },
		],
	],
	// An explicit switch turns off the service's focus recovery, which needs tauri-plugin-wdio IPC and
	// otherwise stalls every find and click for 5 seconds.
	before: () => browser.switchToWindow('main'),
	framework: 'mocha',
	reporters: ['spec'],
	mochaOpts: { timeout: 60_000 },
	logLevel: 'warn',
}
