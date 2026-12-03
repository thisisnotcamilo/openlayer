import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import postgres from 'postgres'

export const TEST_SERVICE_COMPOSE_FILE = 'docker-compose.test.yml'
export const TEST_POSTGRES_HOST = '127.0.0.1'
export const TEST_POSTGRES_USER = 'postgres'
export const TEST_POSTGRES_PASSWORD = 'openlayer_test_password'
export const TEST_POSTGRES_ADMIN_DATABASE = 'postgres'
export const TEST_ELECTRIC_SECRET = 'openlayer_test_secret'
export const TEST_POSTGRES_DATABASE_PLACEHOLDER = '{database}'

// Below the macOS ephemeral range (49152+), where devstack and the OS pick their ports.
const CHECKOUT_PORT_RANGE_START = 40_000
const CHECKOUT_PORT_SLOTS = 3_000
// Every process (up, wait, down, each test worker) derives the same values from this path, whatever its cwd.
const CHECKOUT_ROOT = realpathSync(fileURLToPath(new URL('../../..', import.meta.url)))

export type ExternalTestServicesConfig = {
	postgresAdminUrl: string
	postgresDatabaseUrlTemplate: string
	electricUrl: string
	electricSecret: string
	durableStreamsOrigin: string
}

type EnvLike = Record<string, string | undefined>

export type ExternalTestServiceName = 'postgres' | 'electric' | 'durable-streams'

type WaitForExternalTestServicesOptions = {
	timeoutMs?: number
	intervalMs?: number
	/**
	 * Called once per service the first time it becomes ready, with the elapsed
	 * time since the wait started. Useful for profiling which service is the long
	 * pole during startup.
	 */
	onReady?: (service: ExternalTestServiceName, elapsedMs: number) => void
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

function getCheckoutComposeEnv(checkoutRoot: string) {
	const digest = createHash('sha256').update(checkoutRoot).digest()
	const firstPort = CHECKOUT_PORT_RANGE_START + (digest.readUInt32BE(0) % CHECKOUT_PORT_SLOTS) * 3
	const project = `openlayer-test-${digest.toString('hex').slice(0, 10)}`

	return {
		OPENLAYER_TEST_COMPOSE_PROJECT: project,
		DEVSTACK_TEST_POSTGRES_PORT: String(firstPort),
		DEVSTACK_TEST_ELECTRIC_PORT: String(firstPort + 1),
		DEVSTACK_TEST_DURABLE_STREAMS_PORT: String(firstPort + 2),
		DEVSTACK_TEST_POSTGRES_VOLUME: `${project}-postgres-data`,
		DEVSTACK_TEST_DURABLE_STREAMS_VOLUME: `${project}-durable-streams-data`,
	}
}

/**
 * The environment docker compose needs for this checkout's test services. A devstack env block
 * wins; without one, the project, ports, and volumes derive from the checkout path, so parallel
 * worktrees never share containers or data.
 */
export function getExternalTestServicesComposeEnv(
	env: EnvLike = process.env,
	checkoutRoot: string = CHECKOUT_ROOT,
): EnvLike & ReturnType<typeof getCheckoutComposeEnv> {
	const checkoutEnv = getCheckoutComposeEnv(checkoutRoot)
	for (const name of Object.keys(checkoutEnv) as Array<keyof typeof checkoutEnv>) {
		checkoutEnv[name] = env[name] ?? checkoutEnv[name]
	}
	return { ...env, ...checkoutEnv }
}

export function getExternalTestServicesConfig(
	env: EnvLike = process.env,
	checkoutRoot: string = CHECKOUT_ROOT,
): ExternalTestServicesConfig {
	const composeEnv = getExternalTestServicesComposeEnv(env, checkoutRoot)
	const postgresServerUrl = `postgresql://${TEST_POSTGRES_USER}:${TEST_POSTGRES_PASSWORD}@${TEST_POSTGRES_HOST}:${composeEnv.DEVSTACK_TEST_POSTGRES_PORT}`
	const config: ExternalTestServicesConfig = {
		postgresAdminUrl:
			env.OPENLAYER_TEST_POSTGRES_ADMIN_URL ?? `${postgresServerUrl}/${TEST_POSTGRES_ADMIN_DATABASE}`,
		postgresDatabaseUrlTemplate:
			env.OPENLAYER_TEST_POSTGRES_DATABASE_URL_TEMPLATE ??
			`${postgresServerUrl}/${TEST_POSTGRES_DATABASE_PLACEHOLDER}`,
		electricUrl:
			env.OPENLAYER_TEST_ELECTRIC_URL ?? `http://${TEST_POSTGRES_HOST}:${composeEnv.DEVSTACK_TEST_ELECTRIC_PORT}`,
		electricSecret: env.OPENLAYER_TEST_ELECTRIC_SECRET ?? TEST_ELECTRIC_SECRET,
		durableStreamsOrigin:
			env.OPENLAYER_TEST_DURABLE_STREAMS_ORIGIN ??
			`http://${TEST_POSTGRES_HOST}:${composeEnv.DEVSTACK_TEST_DURABLE_STREAMS_PORT}`,
	}

	validateExternalTestServicesConfig(config)

	return config
}

export function validateExternalTestServicesConfig(config: ExternalTestServicesConfig): void {
	assertValidUrl('OPENLAYER_TEST_POSTGRES_ADMIN_URL', config.postgresAdminUrl)
	assertValidUrl('OPENLAYER_TEST_ELECTRIC_URL', config.electricUrl)
	assertValidUrl('OPENLAYER_TEST_DURABLE_STREAMS_ORIGIN', config.durableStreamsOrigin)

	if (!config.postgresDatabaseUrlTemplate.includes(TEST_POSTGRES_DATABASE_PLACEHOLDER)) {
		throw new Error('OPENLAYER_TEST_POSTGRES_DATABASE_URL_TEMPLATE must include the {database} placeholder.')
	}

	if (!config.electricSecret) {
		throw new Error('OPENLAYER_TEST_ELECTRIC_SECRET must not be empty.')
	}
}

function assertValidUrl(name: string, value: string): void {
	try {
		new URL(value)
	} catch (error) {
		throw new Error(`${name} must be a valid URL. ${(error as Error).message}`)
	}
}

export function formatPostgresDatabaseUrl(config: ExternalTestServicesConfig, databaseName: string): string {
	return config.postgresDatabaseUrlTemplate.replace(TEST_POSTGRES_DATABASE_PLACEHOLDER, databaseName)
}

export function getExternalTestServicesElectricShapeUrl(config: ExternalTestServicesConfig): string {
	return new URL('/v1/shape', config.electricUrl).toString()
}

/** Run these args with `getExternalTestServicesComposeEnv()` as the environment. */
export function getExternalTestServicesComposeArgs(
	args: string[] = [],
	env: EnvLike = process.env,
	checkoutRoot: string = CHECKOUT_ROOT,
): string[] {
	return [
		'docker',
		'compose',
		'--env-file',
		'/dev/null',
		'-f',
		TEST_SERVICE_COMPOSE_FILE,
		'-p',
		getExternalTestServicesComposeEnv(env, checkoutRoot).OPENLAYER_TEST_COMPOSE_PROJECT,
		...args,
	]
}

export function getExternalTestServicesRecoveryCommands(): {
	up: string
	down: string
	logs: string
} {
	const composeEnv = getExternalTestServicesComposeEnv()
	const assignments = Object.keys(getCheckoutComposeEnv(CHECKOUT_ROOT))
		.map((name) => `${name}=${composeEnv[name]}`)
		.join(' ')
	const command = (args: string[]) => `${assignments} ${getExternalTestServicesComposeArgs(args).join(' ')}`

	return {
		up: command(['up', '-d']),
		down: command(['down', '-v']),
		logs: command(['logs', '-f']),
	}
}

export function formatExternalTestServicesError(
	message: string,
	config: ExternalTestServicesConfig = getExternalTestServicesConfig(),
): string {
	const commands = getExternalTestServicesRecoveryCommands()

	return [
		'External test services are unavailable.',
		message,
		'',
		'Expected configuration:',
		`- Postgres admin URL: ${config.postgresAdminUrl}`,
		`- Postgres database URL template: ${config.postgresDatabaseUrlTemplate}`,
		`- Electric URL: ${config.electricUrl}`,
		`- Durable Streams origin: ${config.durableStreamsOrigin}`,
		'',
		'Recovery commands:',
		`- ${commands.up}`,
		`- ${commands.down}`,
		`- ${commands.logs}`,
	].join('\n')
}

async function checkPostgresReady(config: ExternalTestServicesConfig): Promise<void> {
	const sql = postgres(config.postgresAdminUrl, {
		max: 1,
		connect_timeout: 3,
		idle_timeout: 1,
	})

	try {
		await sql`select 1`
	} catch (error) {
		throw new Error(
			formatExternalTestServicesError(
				`Postgres did not accept connections at ${config.postgresAdminUrl}. ${(error as Error).message}`,
				config,
			),
		)
	} finally {
		await sql.end({ timeout: 1 })
	}
}

async function checkElectricReady(config: ExternalTestServicesConfig): Promise<void> {
	let response: Response

	try {
		response = await fetch(`${config.electricUrl}/v1/health`, {
			signal: AbortSignal.timeout(3_000),
		})
	} catch (error) {
		throw new Error(
			formatExternalTestServicesError(
				`Electric did not respond at ${config.electricUrl}/v1/health. ${(error as Error).message}`,
				config,
			),
		)
	}

	if (response.status !== 200 && response.status !== 202) {
		const body = await response.text().catch(() => '')

		throw new Error(
			formatExternalTestServicesError(
				`Electric healthcheck returned ${response.status}${body ? `: ${body}` : ''}`,
				config,
			),
		)
	}
}

async function checkDurableStreamsReady(config: ExternalTestServicesConfig): Promise<void> {
	const readyUrl = `${config.durableStreamsOrigin}/readyz`
	try {
		const response = await fetch(readyUrl, { signal: AbortSignal.timeout(3_000) })
		if (response.ok) return
		throw new Error(`HTTP ${response.status}`)
	} catch (error) {
		throw new Error(
			formatExternalTestServicesError(
				`Durable Streams did not become ready at ${readyUrl}. ${(error as Error).message}`,
				config,
			),
		)
	}
}

const EXTERNAL_TEST_SERVICE_CHECKS: ReadonlyArray<{
	name: ExternalTestServiceName
	check: (config: ExternalTestServicesConfig) => Promise<void>
}> = [
	{ name: 'postgres', check: checkPostgresReady },
	{ name: 'electric', check: checkElectricReady },
	{ name: 'durable-streams', check: checkDurableStreamsReady },
]

export async function verifyExternalTestServices(config: ExternalTestServicesConfig): Promise<void> {
	validateExternalTestServicesConfig(config)

	for (const { check } of EXTERNAL_TEST_SERVICE_CHECKS) {
		await check(config)
	}
}

export async function waitForExternalTestServices(
	config: ExternalTestServicesConfig,
	options: WaitForExternalTestServicesOptions = {},
): Promise<void> {
	// Electric boots in 1.5s locally but has taken 13s on a good CI runner and over 30s on a slow one.
	const timeoutMs = options.timeoutMs ?? 120_000
	const intervalMs = options.intervalMs ?? 500
	const startedAt = Date.now()
	let lastError: Error | null = null

	// Track which services are still pending so each can be reported ready
	// independently (helps profile which service is the long pole).
	const pending = new Map(EXTERNAL_TEST_SERVICE_CHECKS.map(({ name, check }) => [name, check]))

	validateExternalTestServicesConfig(config)

	while (Date.now() - startedAt < timeoutMs) {
		// Checks are ordered by dependency (electric needs postgres), so stop at
		// the first not-yet-ready service this round rather than waste time on
		// dependents that cannot be ready yet.
		for (const [name, check] of [...pending]) {
			try {
				await check(config)
				pending.delete(name)
				options.onReady?.(name, Date.now() - startedAt)
			} catch (error) {
				lastError = error as Error
				break
			}
		}

		if (pending.size === 0) {
			return
		}

		await delay(intervalMs)
	}

	throw new Error(lastError?.message ?? formatExternalTestServicesError('Timed out waiting for services.', config))
}
