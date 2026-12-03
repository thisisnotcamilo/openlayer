// A suite-owned daemon. The devstack's own daemon belongs to the developer and keeps running real Claude; this
// one runs as an e2e owner, on its own host id, with the fake agent and its own state directory. The proxy's
// daemon session filter matches host and creator (packages/db/src/authz.ts), so neither daemon ever sees the
// other's sessions.

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { mintCredential } from '@openlayer/identity/testing'
import { drizzle } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import postgres from 'postgres'

import type { StackDatabase } from './stack-database'

export interface E2eDaemon {
	readonly hostId: string
	readonly logPath: string
	/** STUB_CLAUDE_CODE_LOG: every protocol line the fake read and wrote. */
	readonly agentLogPath: string
	/** SIGTERM, then waits for exit; the daemon reports its host offline on the way out. */
	stop(): Promise<void>
}

/** The host id for a slot: a uuid from sha256, stable across runs, so offline host rows do not pile up. */
export function e2eHostId(stackId: string, slot: number): string {
	const hex = createHash('sha256').update(`openlayer-e2e:${stackId}:${slot}`).digest('hex')
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function mintDaemonCredential(databaseUrl: string, userId: string, hostId: string): Promise<string> {
	const client = postgres(databaseUrl, { max: 1, onnotice: () => {} })
	try {
		const minted = await Effect.runPromise(mintCredential(drizzle(client), { kind: 'daemon', userId, hostId }))
		return minted.token
	} finally {
		await client.end({ timeout: 5 })
	}
}

// The developer's daemon credential and identity pin must never reach the suite's daemon.
const DEVELOPER_DAEMON_VARIABLES = ['DAEMON_IDENTITY', 'OPENLAYER_DAEMON_EXPECTED_IDENTITY', 'OPENLAYER_DAEMON_TOKEN']

/**
 * Spawns `bun --bun apps/openlayer-daemon/src/daemon.ts` with the fake agent and its own state directory, the
 * credential handed over on stdin. Resolves once this daemon's own heartbeat has marked the host online (an earlier run's row does not count); rejects with
 * the log tail if the process exits first.
 */
export async function startE2eDaemon(input: {
	readonly repoRoot: string
	readonly databaseUrl: string
	readonly database: StackDatabase
	readonly ownerUserId: string
	readonly hostId: string
	readonly stateDirectory: string
	/** The daemon's HOME: task workspaces land under its ~/.openlayer/workspaces, never the developer's. */
	readonly home: string
	/** Where daemon.log and agent.log go. */
	readonly logDirectory: string
}): Promise<E2eDaemon> {
	await mkdir(input.stateDirectory, { recursive: true })
	await mkdir(input.logDirectory, { recursive: true })
	const logPath = join(input.logDirectory, 'daemon.log')
	const agentLogPath = join(input.logDirectory, 'agent.log')
	const credential = await mintDaemonCredential(input.databaseUrl, input.ownerUserId, input.hostId)
	const environment: NodeJS.ProcessEnv = { ...process.env }
	for (const variable of DEVELOPER_DAEMON_VARIABLES) delete environment[variable]
	Object.assign(environment, {
		HOME: input.home,
		OPENLAYER_DAEMON_CREDENTIAL_STDIN: '1',
		OPENLAYER_CLAUDE_PATH: join(input.repoRoot, 'scripts/stub-claude-code'),
		OPENLAYER_STATE_DIR: input.stateDirectory,
		// The root .env points LOG_BASE at the developer's stack logs.
		LOG_BASE: join(input.stateDirectory, 'logs'),
		// Also sends the daemon's own log lines to stdout, so daemon.log holds every line of a failed test.
		LOG_LEVEL: 'info',
		OPENLAYER_DAEMON_PARENT_PID: String(process.pid),
		NODE_USE_SYSTEM_CA: '1',
		OPENLAYER_DAEMON_FORCE_LOCAL_PLUGIN: 'true',
		STUB_CLAUDE_CODE_LOG: agentLogPath,
	})
	const daemonDirectory = join(input.repoRoot, 'apps/openlayer-daemon')
	const child = spawn('bun', ['--bun', join(daemonDirectory, 'src', 'daemon.ts')], {
		cwd: daemonDirectory,
		env: environment,
		stdio: ['pipe', 'pipe', 'pipe'],
	})
	const log = createWriteStream(logPath)
	child.stdout.pipe(log)
	child.stderr.pipe(log)
	child.stdin.end(credential)
	const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))

	const startedAt = Date.now()
	const logTail = async () => (await readFile(logPath, 'utf8').catch(() => '')).split('\n').slice(-40).join('\n')
	const online = (async () => {
		while (child.exitCode === null) {
			if (await input.database.isHostOnlineSince(input.hostId, input.ownerUserId, startedAt)) return true
			await new Promise((resolve) => setTimeout(resolve, 250))
		}
		return false
	})()
	const ready = await Promise.race([online, exited.then(() => false)])
	if (!ready) throw new Error(`the e2e daemon exited before its host came online:\n${await logTail()}`)

	return {
		hostId: input.hostId,
		logPath,
		agentLogPath,
		async stop() {
			if (child.exitCode !== null) return
			child.kill('SIGTERM')
			await exited
		},
	}
}
