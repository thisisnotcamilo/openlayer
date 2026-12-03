import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { test as base, expect } from '@playwright/test'

import type { Actor, ActorManifest } from './actor-manifest'
import { manifestPath } from './actor-manifest'
import { type ActorPage, openActorPage } from './actor-page'
import { type E2eDaemon, e2eHostId, startE2eDaemon } from './e2e-daemon'
import { connectStackDatabase, type StackDatabase } from './stack-database'
import { readStackTarget, type StackTarget } from './stack-target'

const git = promisify(execFile)

/** Remote urls under this prefix resolve to bare repositories in the slot's state directory. */
const REMOTE_PREFIX = 'https://github.com/openlayer-e2e/'

export interface E2eRepository {
	/** The checkout the host remembers for the repository; the daemon makes task worktrees from it. */
	readonly sourcePath: string
	readonly remoteUrl: string
	readonly repositoryIdentity: string
	readonly headCommit: string
}

/** The host the slot's daemon heartbeats as, and the directories its sessions run in. */
interface E2eHost {
	readonly id: string
	/** A fresh plain directory for one test's "No worktree" session. */
	newDirectory(token: string): Promise<string>
	/** A fresh git repository with one commit and a fetchable origin, for one test's project task. */
	newRepository(token: string): Promise<E2eRepository>
	/** The home of the slot's daemon: task workspaces land under its ~/.openlayer/workspaces. */
	readonly home: string
}

/** Everything one worker slot owns. No two workers write the same row, file or process. */
export interface World {
	readonly slot: number
	/** An administrator who owns the host. */
	readonly owner: Actor
	/** A member; journeys grant it edit access. */
	readonly collaborator: Actor
	/** A member; journeys leave it at read access. */
	readonly viewer: Actor
	readonly host: E2eHost
}

interface WorkerFixtures {
	target: StackTarget
	stack: StackDatabase
	world: World
}

interface TestFixtures {
	daemon: E2eDaemon
	/** A new browser context signed in as `actor`. Each call is a separate context, closed after the test. */
	openAs: (actor: Actor) => Promise<ActorPage>
	/** Unique per run, test and repeat: put it in every name, prompt and file a test creates. */
	token: string
}

const gitIdentity = ['-c', 'user.email=e2e@openlayer.localhost', '-c', 'user.name=openlayer e2e']

export const test = base.extend<TestFixtures, WorkerFixtures>({
	target: [async ({}, use) => use(readStackTarget()), { scope: 'worker' }],

	stack: [
		async ({ target }, use) => {
			const database = connectStackDatabase(target.databaseUrl)
			await use(database)
			await database.close()
		},
		{ scope: 'worker' },
	],

	world: [
		async ({ target, stack }, use, workerInfo) => {
			const slot = workerInfo.parallelIndex
			const manifest = JSON.parse(await readFile(manifestPath(target.stackId), 'utf8')) as ActorManifest
			const actors = manifest[String(slot)]
			if (!actors) throw new Error(`global setup signed in no actors for worker slot ${slot}`)
			await stack.archiveOpenTasks(actors.owner.userId)

			const stateDirectory = join(workerInfo.project.outputDir, `slot-${slot}`)
			const home = join(stateDirectory, 'home')
			const remotes = join(stateDirectory, 'remotes')
			const scratch = join(stateDirectory, 'scratch')
			await mkdir(home, { recursive: true })
			await writeFile(
				join(home, '.gitconfig'),
				`[url "file://${remotes}/"]\n\tinsteadOf = ${REMOTE_PREFIX}\n[user]\n\tname = openlayer e2e\n\temail = e2e@openlayer.localhost\n`,
			)
			await use({
				slot,
				owner: actors.owner,
				collaborator: actors.collaborator,
				viewer: actors.viewer,
				host: {
					id: e2eHostId(target.stackId, slot),
					home,
					async newDirectory(token) {
						const directory = join(scratch, token)
						await mkdir(directory, { recursive: true })
						return directory
					},
					async newRepository(token) {
						const sourcePath = join(scratch, `${token}-source`)
						const bare = join(remotes, `${token}.git`)
						const remoteUrl = `${REMOTE_PREFIX}${token}.git`
						await mkdir(sourcePath, { recursive: true })
						await git('git', ['init', '-q', '-b', 'main', sourcePath])
						await writeFile(join(sourcePath, 'README.md'), `# ${token}\n`)
						await writeFile(join(sourcePath, '.gitignore'), '.openlayer\n')
						await git('git', ['-C', sourcePath, 'add', '.'])
						await git('git', ['-C', sourcePath, ...gitIdentity, 'commit', '-qm', 'Initial commit'])
						await git('git', ['init', '-q', '--bare', '-b', 'main', bare])
						await git('git', ['-C', sourcePath, 'push', '-q', bare, 'main'])
						await git('git', ['-C', sourcePath, 'remote', 'add', 'origin', remoteUrl])
						const { stdout } = await git('git', ['-C', sourcePath, 'rev-parse', 'HEAD'])
						return {
							sourcePath,
							remoteUrl,
							repositoryIdentity: `github.com/openlayer-e2e/${token}`,
							headCommit: stdout.trim(),
						}
					},
				},
			})
		},
		{ scope: 'worker' },
	],

	// A daemon per test: each journey starts from a daemon with no history, and a failed test gets its whole log.
	daemon: [
		async ({ target, stack, world }, use, testInfo) => {
			const daemon = await startE2eDaemon({
				repoRoot: target.repoRoot,
				databaseUrl: target.databaseUrl,
				database: stack,
				ownerUserId: world.owner.userId,
				hostId: world.host.id,
				stateDirectory: join(testInfo.project.outputDir, `slot-${world.slot}`),
				home: world.host.home,
				logDirectory: testInfo.outputDir,
			})
			await use(daemon)
			await daemon.stop()
			if (testInfo.status !== testInfo.expectedStatus) {
				await testInfo.attach('daemon.log', { path: daemon.logPath })
				await testInfo.attach('agent.log', { path: daemon.agentLogPath })
			}
		},
		{ auto: true },
	],

	openAs: async ({ browser, target }, use) => {
		const contexts: Array<{ close(): Promise<void> }> = []
		await use(async (actor) => {
			const context = await browser.newContext({ storageState: actor.storageStatePath })
			contexts.push(context)
			return openActorPage(context, actor, { apiUrl: target.apiUrl, appUrl: target.appUrl })
		})
		await Promise.all(contexts.map((context) => context.close()))
	},

	token: async ({}, use, testInfo) => {
		const testHash = createHash('sha256').update(testInfo.testId).digest('hex').slice(0, 6)
		await use(`e${process.env.E2E_RUN_ID}${testHash}r${testInfo.repeatEachIndex}`)
	},
})

export { expect }
