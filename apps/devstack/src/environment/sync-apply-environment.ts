import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { Context, Data, Effect, Layer, Schedule } from 'effect'

import { regenerateCaddyConfig } from '../lib/caddy'
import { createComposeUpCommand } from '../lib/compose'
import { createDevstackDockerProcessEnvironment } from '../lib/docker-config'
import { renderStackEnvLines, replaceDevstackEnvBlock } from '../lib/env-block'
import { writeNativeStackConfig } from '../lib/native-config'
import { waitForPostgres } from '../lib/postgres'
import { readRegistry, withRegistryLock, writeRegistry, type DevstackRegistry, type StackRecord } from '../lib/registry'
import { InstanceSettingsSeed } from '../lib/seed'
import { writeWorkspaceConfig } from '../lib/workspace-config'

export class SyncApplyEnvironmentError extends Data.TaggedError('SyncApplyEnvironmentError')<{
	readonly operation: string
	readonly reason: string
	readonly cause?: unknown
}> {}

export interface SyncApplyEnvironmentShape {
	readonly persistRegistry: (input: {
		readonly registryPath: string
		readonly stack: StackRecord
	}) => Effect.Effect<DevstackRegistry, SyncApplyEnvironmentError>
	readonly installWorkspaceProjection: (input: {
		readonly repoRoot: string
		readonly registryPath: string
		readonly stack: StackRecord
	}) => Effect.Effect<void, SyncApplyEnvironmentError>
	readonly installCaddyRoutes: (input: {
		readonly registryPath: string
		readonly registry: DevstackRegistry
	}) => Effect.Effect<void, SyncApplyEnvironmentError>
	readonly startCompose: (input: {
		readonly registryPath: string
		readonly stack: StackRecord
	}) => Effect.Effect<void, SyncApplyEnvironmentError>
	readonly setupPostgres: (stack: StackRecord) => Effect.Effect<void, SyncApplyEnvironmentError>
	readonly seedInstanceSettings: (stack: StackRecord) => Effect.Effect<void, SyncApplyEnvironmentError>
}

export class SyncApplyEnvironment extends Context.Service<SyncApplyEnvironment, SyncApplyEnvironmentShape>()(
	'devstack/SyncApplyEnvironment',
) {}

const attempt = <A>(operation: string, evaluate: () => Promise<A>): Effect.Effect<A, SyncApplyEnvironmentError> =>
	Effect.tryPromise({
		try: evaluate,
		catch: (cause) =>
			new SyncApplyEnvironmentError({
				operation,
				reason: String(cause),
				cause,
			}),
	}).pipe(Effect.withSpan(`devstack.environment.${operation}`))

async function readEnv(path: string): Promise<string> {
	try {
		return await readFile(path, 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
		throw error
	}
}

async function installWorkspaceProjection(repoRoot: string, registryPath: string, stack: StackRecord): Promise<void> {
	const envPath = join(repoRoot, '.env')
	const existing = await readEnv(envPath)
	const updated = replaceDevstackEnvBlock(existing, renderStackEnvLines(stack, registryPath))
	const temporaryPath = `${envPath}.${process.pid}.${crypto.randomUUID()}.tmp`
	await writeFile(temporaryPath, updated, { mode: 0o600 })
	await rename(temporaryPath, envPath)
	await writeNativeStackConfig(repoRoot, stack)
	await writeWorkspaceConfig(repoRoot, stack.id)
}

async function runCommand(input: {
	readonly command: string
	readonly args: readonly string[]
	readonly cwd: string
	readonly env?: Record<string, string>
}): Promise<void> {
	const child = Bun.spawn([input.command, ...input.args], {
		cwd: input.cwd,
		env: input.env ? { ...process.env, ...input.env } : process.env,
		stdout: 'inherit',
		stderr: 'inherit',
	})
	const exitCode = await child.exited
	if (exitCode !== 0) throw new Error(`${input.command} exited with code ${exitCode}`)
}

function createStackProcessEnvironment(stack: StackRecord, registryPath: string): Record<string, string> {
	return Object.fromEntries(
		renderStackEnvLines(stack, registryPath).map((line) => {
			const separator = line.indexOf('=')
			if (separator < 1) throw new Error(`Invalid generated environment line: ${line}`)
			return [line.slice(0, separator), line.slice(separator + 1)]
		}),
	)
}

export const SyncApplyEnvironmentLive = Layer.effect(
	SyncApplyEnvironment,
	Effect.gen(function* () {
		const instanceSettingsSeed = yield* InstanceSettingsSeed
		return {
			persistRegistry: ({ registryPath, stack }) =>
				attempt('persist_registry', () =>
					withRegistryLock(registryPath, async () => {
						const registry = await readRegistry(registryPath)
						const next = { ...registry, stacks: { ...registry.stacks, [stack.id]: stack } }
						await writeRegistry(registryPath, next)
						return next
					}),
				),
			installWorkspaceProjection: ({ repoRoot, registryPath, stack }) =>
				attempt('install_workspace_projection', () =>
					installWorkspaceProjection(repoRoot, registryPath, stack),
				),
			installCaddyRoutes: ({ registryPath, registry }) =>
				attempt('install_caddy_routes', () => regenerateCaddyConfig(registryPath, registry, { reload: false })),
			startCompose: ({ registryPath, stack }) =>
				attempt('start_compose', async () => {
					const dockerEnvironment = await createDevstackDockerProcessEnvironment(registryPath)
					const command = createComposeUpCommand(stack)
					await runCommand({
						...command,
						env: {
							...createStackProcessEnvironment(stack, registryPath),
							...dockerEnvironment,
						},
					})
				}).pipe(Effect.retry({ times: 2, schedule: Schedule.spaced('1 second') })),
			setupPostgres: (stack) =>
				attempt('setup_postgres', async () => {
					await waitForPostgres(stack.postgres.databaseUrl)
					await runCommand({
						command: 'bun',
						args: ['apps/openlayer-migrator/index.js', 'packages/db/drizzle'],
						cwd: stack.worktreePath,
						env: { DATABASE_URL: stack.postgres.databaseUrl },
					})
				}),
			seedInstanceSettings: (stack) =>
				instanceSettingsSeed.seed({ databaseUrl: stack.postgres.databaseUrl }).pipe(
					Effect.catchTag('InstanceSettingsSeedError', (error) =>
						Effect.fail(
							new SyncApplyEnvironmentError({
								operation: 'seed_instance_settings',
								reason: error.reason,
								cause: error,
							}),
						),
					),
				),
		} satisfies SyncApplyEnvironmentShape
	}),
)
