#!/usr/bin/env bun

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, readlink, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { readRegistry, type DevstackRegistry, type StackRecord } from '../apps/devstack/src/lib/registry'

const HELP = `Remove build leftovers, stale logs, and orphaned Docker resources from this machine.

bun run clean                    preview the safe tier (deletes nothing)
bun run clean -- --deep          preview the safe and deep tiers
bun run clean -- --apply         delete the safe tier
bun run clean -- --deep --apply  delete both tiers

safe: compile leftovers (*.bun-build), daemon logs older than 7 days or empty for a day,
      stopped containers and unused volumes of devstack projects no longer in the registry,
      git worktree records whose directory is gone, and agent leftovers:
      - agent worktrees in .claude/worktrees whose branch is in main and that have no changes,
      - .claude/worktrees checkouts git no longer tracks, when every file is already in git history,
      - worktree-agent-* branches whose commits are all in main,
      - registered devstacks whose worktree directory is gone.
deep: apps/*/dist, apps/openlayer-native/bin, apps/openlayer-native/target (the next native
      build starts cold), openlayer-test volumes, and the Bun install cache.

Never touches node_modules, .env files, running containers, files a process has open, or
worktrees outside .claude/worktrees (those are listed for review).
`

const DAY_MS = 24 * 60 * 60 * 1000
const STALE_AFTER_MS = 7 * DAY_MS
const EMPTY_LOG_GRACE_MS = DAY_MS
const DEVSTACK_PROJECT_PREFIX = 'devstk-'
// test:local:services names each checkout's compose project openlayer-test-<checkout hash>.
const TEST_SERVICE_PROJECT_PATTERN = /^openlayer-test(-[0-9a-f]+)?$/
const AGENT_WORKTREES_DIRECTORY = join('.claude', 'worktrees')
const AGENT_BRANCH_PREFIX = 'worktree-agent-'
const COMPOSE_PROJECT_LABEL = 'com.docker.compose.project'

export type Tier = 'safe' | 'deep'

export type Removal = {
	tier: Tier
	label: string
	bytes: number
	remove: () => Promise<void>
}

type HostLayout = { repoRoot: string; home: string; now: number }

export async function planFileRemovals(layout: HostLayout): Promise<Removal[]> {
	const { repoRoot, home, now } = layout
	const removals: Removal[] = []
	// Inside the checkout, never delete a tracked file: output folders such as apps/openlayer-native/bin
	// hold a tracked .gitignore that keeps the folder in the repository. `git clean -X` is no substitute:
	// given target/debug, it removes the whole ignored target/ folder.
	const removePath = (path: string) => async () => {
		const git = (...args: string[]) => gitFiles(repoRoot, ...args, '--', path)
		if (!path.startsWith(`${repoRoot}/`) || (await git('ls-files')).length === 0) {
			return rm(path, { recursive: true, force: true })
		}
		const ignored = await git('ls-files', '--others', '--ignored', '--exclude-standard')
		await Promise.all(ignored.map((file) => rm(join(repoRoot, file), { force: true })))
	}
	const add = async (tier: Tier, path: string, note = '') =>
		removals.push({
			tier,
			label: `${displayPath(path, layout)}${note}`,
			bytes: await diskUsage(path),
			remove: removePath(path),
		})

	const apps = await listDirectories(join(repoRoot, 'apps'))
	for (const app of apps) {
		for (const name of await readdir(app)) if (/^\..+\.bun-build$/.test(name)) await add('safe', join(app, name))
	}

	const logDirectory = join(home, '.openlayer', 'openlayer', 'logs')
	const staleLogs = (await listFiles(logDirectory)).filter((log) => {
		const age = now - log.mtimeMs
		return age > STALE_AFTER_MS || (log.size === 0 && age > EMPTY_LOG_GRACE_MS)
	})
	if (staleLogs.length) {
		removals.push({
			tier: 'safe',
			label: `${staleLogs.length} stale or empty log file(s) in ${displayPath(logDirectory, layout)}`,
			bytes: staleLogs.reduce((sum, log) => sum + log.size, 0),
			remove: async () => void (await Promise.all(staleLogs.map((log) => rm(log.path, { force: true })))),
		})
	}

	for (const app of apps) if (await exists(join(app, 'dist'))) await add('deep', join(app, 'dist'))
	const nativeBin = join(repoRoot, 'apps', 'openlayer-native', 'bin')
	const hasBuiltDaemon = async () =>
		(await gitFiles(repoRoot, 'ls-files', '--others', '--ignored', '--exclude-standard', '--', nativeBin)).length >
		0
	if ((await exists(nativeBin)) && (await hasBuiltDaemon())) await add('deep', nativeBin)

	const cargoTarget = join(repoRoot, 'apps', 'openlayer-native', 'target')
	if (await exists(cargoTarget)) await add('deep', cargoTarget)

	return removals
}

type ComposeContainer = { id: string; project: string; running: boolean }
type ComposeVolume = { name: string; project: string }

/** Devstack compose projects that no registered stack (or its test services) owns. */
export function selectOrphanProjects(projects: Iterable<string>, registry: DevstackRegistry): Set<string> {
	const registered = new Set(
		Object.values(registry.stacks).flatMap((stack) => [stack.composeProject, stack.testServices?.composeProject]),
	)
	return new Set([...projects].filter((p) => p.startsWith(DEVSTACK_PROJECT_PREFIX) && !registered.has(p)))
}

type DockerPlan = { removals: Removal[]; runningProjects: Set<string> }

async function planDockerRemovals(registry: DevstackRegistry): Promise<DockerPlan | 'docker-unavailable'> {
	if ((await run(['docker', 'info'])).exitCode !== 0) return 'docker-unavailable'

	const containers = (
		await output([
			'docker',
			'ps',
			'-a',
			'--filter',
			`label=${COMPOSE_PROJECT_LABEL}`,
			'--format',
			`{{.ID}}\t{{.Label "${COMPOSE_PROJECT_LABEL}"}}\t{{.State}}`,
		])
	).map(([id, project, state]): ComposeContainer => ({ id: id!, project: project!, running: state === 'running' }))
	const volumes = (
		await output([
			'docker',
			'volume',
			'ls',
			'--filter',
			`label=${COMPOSE_PROJECT_LABEL}`,
			'--format',
			`{{.Name}}\t{{.Label "${COMPOSE_PROJECT_LABEL}"}}`,
		])
	).map(([name, project]): ComposeVolume => ({ name: name!, project: project! }))

	const projectTiers = new Map<string, Tier>()
	const orphans = selectOrphanProjects(
		[...containers, ...volumes].map((item) => item.project),
		registry,
	)
	for (const project of orphans) projectTiers.set(project, 'safe')
	for (const { project } of [...containers, ...volumes])
		if (TEST_SERVICE_PROJECT_PATTERN.test(project)) projectTiers.set(project, 'deep')

	const volumeSizes = await dockerVolumeSizes()
	const removals: Removal[] = []
	// Containers first: Docker refuses to remove a volume that any container still references.
	for (const container of containers) {
		const tier = projectTiers.get(container.project)
		if (!tier || container.running) continue
		removals.push({
			tier,
			label: `docker container ${container.id} (${container.project})`,
			bytes: 0,
			remove: () => mustRun(['docker', 'rm', container.id]),
		})
	}
	for (const volume of volumes) {
		const tier = projectTiers.get(volume.project)
		// A running container means the project is in use, even if the registry has lost track of it.
		if (!tier || containers.some((c) => c.project === volume.project && c.running)) continue
		removals.push({
			tier,
			label: `docker volume ${volume.name} (${volume.project})`,
			bytes: volumeSizes.get(volume.name) ?? 0,
			remove: () => mustRun(['docker', 'volume', 'rm', volume.name]),
		})
	}
	const runningProjects = new Set(containers.filter((c) => c.running).map((c) => c.project))
	return { removals, runningProjects }
}

async function planToolRemovals(layout: HostLayout): Promise<Removal[]> {
	const removals: Removal[] = []

	// git reports prunable records on stderr.
	const { stderr } = await run(['git', '-C', layout.repoRoot, 'worktree', 'prune', '--dry-run', '--verbose'])
	const prunable = stderr.split('\n').filter((line) => line.startsWith('Removing '))
	if (prunable.length) {
		removals.push({
			tier: 'safe',
			label: `${prunable.length} git worktree record(s) whose directory is gone`,
			bytes: 0,
			remove: () => mustRun(['git', '-C', layout.repoRoot, 'worktree', 'prune']),
		})
	}

	const bunCache = (await output(['bun', 'pm', 'cache']))[0]?.[0]
	if (bunCache && (await exists(bunCache))) {
		removals.push({
			tier: 'deep',
			label: displayPath(bunCache, layout),
			bytes: await diskUsage(bunCache),
			remove: () => mustRun(['bun', 'pm', 'cache', 'rm']),
		})
	}
	return removals
}

type GitWorktree = { path: string; branch: string | null; prunable: boolean }

async function listGitWorktrees(repoRoot: string): Promise<GitWorktree[]> {
	const porcelain = (await run(['git', '-C', repoRoot, 'worktree', 'list', '--porcelain'])).stdout
	return porcelain
		.trim()
		.split('\n\n')
		.slice(1)
		.flatMap((block) => {
			const path = block.match(/^worktree (.+)$/m)?.[1]
			if (!path) return []
			const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null
			return [{ path, branch, prunable: /^prunable/m.test(block) }]
		})
}

/** True when main holds the branch's work, merged as is or rebased and cherry-picked as identical patches. */
async function isInMain(repoRoot: string, branch: string): Promise<boolean> {
	if ((await run(['git', '-C', repoRoot, 'merge-base', '--is-ancestor', branch, 'main'])).exitCode === 0) return true
	const cherry = await run(['git', '-C', repoRoot, 'cherry', 'main', branch])
	return cherry.exitCode === 0 && !/^\+/m.test(cherry.stdout)
}

/** The devstack registry, and which compose projects have running containers; null when Docker is not running. */
export type StackState = { registry: DevstackRegistry; registryPath: string; runningProjects: ReadonlySet<string> }

export type WorktreePlan = { removals: Removal[]; kept: string[] }

/**
 * Agent leftovers: worktrees and checkouts under .claude/worktrees, worktree-agent-* branches, and devstacks whose
 * worktree is gone. Each is removed only with proof that no work is lost; everything else is kept with its reason.
 */
export async function planWorktreeRemovals(layout: HostLayout, stacks: StackState | null): Promise<WorktreePlan> {
	const repoRoot = await realpath(layout.repoRoot)
	const agentRoot = join(repoRoot, AGENT_WORKTREES_DIRECTORY)
	const removals: Removal[] = []
	const kept: string[] = []
	const keep = (subject: string, reason: string) => kept.push(`${subject}: ${reason}`)
	const show = (path: string) => displayPath(path, { ...layout, repoRoot })
	const isOpen = openPathMatcher()
	const devstackCli = join(repoRoot, 'apps', 'devstack', 'src', 'cli.ts')

	const stacksAt = (path: string) =>
		Object.values(stacks?.registry.stacks ?? {}).filter((stack) => stack.worktreePath === path)
	const isRunning = (stack: StackRecord) =>
		[stack.composeProject, stack.testServices?.composeProject].some((p) => p && stacks?.runningProjects.has(p))
	/** Why the stacks at a path cannot be torn down now, or null when they can. */
	const stackBlocker = (path: string) => {
		const owned = stacksAt(path)
		if (owned.length && !stacks) return 'Docker is not running, so its devstack cannot be torn down'
		const running = owned.find(isRunning)
		return running ? `devstack ${running.id} has running containers` : null
	}
	const tearDown = (stack: StackRecord) => () =>
		mustRun([process.execPath, devstackCli, 'down', '--stack', stack.id, '--global-stacks', stacks!.registryPath])
	const tearDownStacks = (path: string) => stacksAt(path).map(tearDown)
	const stackNote = (path: string) => {
		const ids = stacksAt(path).map((stack) => stack.id)
		return ids.length ? ` and devstack ${ids.join(', ')}` : ''
	}
	const sequence = (steps: (() => Promise<void>)[]) => async () => {
		for (const step of steps) await step()
	}

	const worktrees = await listGitWorktrees(repoRoot)
	// A prunable record's branch is free: the safe tier prunes the record before it deletes branches.
	const live = worktrees.filter((worktree) => !worktree.prunable)
	const checkedOut = new Set(live.flatMap((worktree) => (worktree.branch ? [worktree.branch] : [])))

	for (const { path, branch } of live.filter((worktree) => worktree.path.startsWith(`${agentRoot}/`))) {
		const subject = `${show(path)}${branch ? ` [${branch}]` : ''}`
		const status = await run(['git', '-C', path, 'status', '--porcelain'])
		const blocker = !branch
			? 'no branch checked out'
			: !(await isInMain(repoRoot, branch))
				? 'branch has commits not in main'
				: status.exitCode !== 0 || status.stdout.trim()
					? 'uncommitted or untracked changes'
					: ((await isOpen(path)) ?? stackBlocker(path))
		if (blocker) {
			keep(subject, blocker)
			continue
		}
		removals.push({
			tier: 'safe',
			label: `agent worktree ${subject}, its branch${stackNote(path)}`,
			bytes: await diskUsage(path),
			remove: sequence([
				...tearDownStacks(path),
				// Without --force, git refuses if changes appeared since the plan was made.
				() => mustRun(['git', '-C', repoRoot, 'worktree', 'remove', path]),
				() => mustRun(['git', '-C', repoRoot, 'branch', '-D', branch!]),
			]),
		})
	}

	const tracked = new Set(worktrees.map((worktree) => worktree.path))
	const findUnrecorded = unrecordedFileFinder(repoRoot)
	for (const path of (await listDirectories(agentRoot)).filter((p) => !tracked.has(p))) {
		const subject = `${show(path)} (no git worktree record)`
		const unrecorded = await findUnrecorded(path)
		const blocker =
			typeof unrecorded === 'string'
				? unrecorded
				: unrecorded.length
					? `${unrecorded.length} file(s) not in git history: ${unrecorded.slice(0, 5).join(', ')}${unrecorded.length > 5 ? ', ...' : ''}`
					: ((await isOpen(path)) ?? stackBlocker(path))
		if (blocker) {
			keep(subject, blocker)
			continue
		}
		removals.push({
			tier: 'safe',
			label: `agent checkout ${subject}${stackNote(path)}`,
			bytes: await diskUsage(path),
			remove: sequence([...tearDownStacks(path), () => rm(path, { recursive: true, force: true })]),
		})
	}

	const agentBranches = (await gitFiles(repoRoot, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).filter(
		(branch) => branch.startsWith(AGENT_BRANCH_PREFIX) && !checkedOut.has(branch),
	)
	for (const branch of agentBranches) {
		if (!(await isInMain(repoRoot, branch))) {
			keep(`branch ${branch}`, 'has commits not in main')
			continue
		}
		removals.push({
			tier: 'safe',
			label: `branch ${branch} (all commits in main)`,
			bytes: 0,
			remove: () => mustRun(['git', '-C', repoRoot, 'branch', '-D', branch]),
		})
	}

	for (const stack of Object.values(stacks?.registry.stacks ?? {})) {
		if (await exists(stack.worktreePath)) continue
		if (isRunning(stack)) {
			keep(`devstack ${stack.id}`, `worktree ${stack.worktreePath} is gone, but its containers are running`)
			continue
		}
		removals.push({
			tier: 'safe',
			label: `devstack ${stack.id} (worktree ${show(stack.worktreePath)} is gone)`,
			bytes: 0,
			remove: tearDown(stack),
		})
	}
	return { removals, kept }
}

/**
 * Lists the non-ignored files in a checkout git no longer tracks whose exact content no commit holds,
 * or returns why the checkout could not be read.
 */
function unrecordedFileFinder(repoRoot: string) {
	let recorded: Promise<Set<string>> | undefined
	return async (directory: string): Promise<string[] | string> => {
		recorded ??= gitFiles(repoRoot, 'rev-list', '--all', '--objects').then(
			(lines) => new Set(lines.map((line) => line.split(' ')[0]!)),
		)
		const gitDirectory = (await gitFiles(repoRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir'))[0]!
		// An index that does not exist reads as empty, so every non-ignored file counts as untracked.
		const emptyIndex = join(tmpdir(), `clean-host-empty-index-${process.pid}`)
		const listing = await run(
			[
				'git',
				'-C',
				directory,
				`--git-dir=${gitDirectory}`,
				'--work-tree=.',
				'ls-files',
				'-z',
				'--others',
				'--exclude-standard',
			],
			{ env: { ...process.env, GIT_INDEX_FILE: emptyIndex } },
		)
		if (listing.exitCode !== 0) return `could not list its files: ${listing.stderr.trim()}`
		const known = await recorded
		const unrecorded: string[] = []
		for (const file of listing.stdout.split('\0').filter(Boolean)) {
			const hash = await blobHash(join(directory, file))
			if (!hash || !known.has(hash)) unrecorded.push(file)
		}
		return unrecorded
	}
}

/**
 * The git blob id of a file or symlink, or null for anything else (such as a nested repository).
 * shortcut: hashes raw bytes and skips clean filters (LFS, eol); add `git hash-object --path` handling if the repo adopts them.
 */
async function blobHash(path: string): Promise<string | null> {
	const info = await lstat(path)
	if (!info.isFile() && !info.isSymbolicLink()) return null
	const content = info.isSymbolicLink() ? Buffer.from(await readlink(path)) : await readFile(path)
	return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')
}

/** Reports why a path is in use: a process has a file or working directory inside it, or lsof cannot tell. */
function openPathMatcher() {
	// This process always has files open, so a probe of it with no output means lsof cannot run here.
	let available: Promise<boolean> | undefined
	return async (directory: string): Promise<string | null> => {
		available ??= run(['lsof', '-w', '-F', 'n', '-p', String(process.pid)]).then(({ stdout }) => stdout.length > 0)
		if (!(await available)) return 'could not check for open files (lsof)'
		// lsof exits 1 when nothing is open, so its output, not its exit code, is the answer.
		const { stdout } = await run(['lsof', '-w', '-F', 'n', '+D', directory])
		return /^n\//m.test(stdout) ? 'a process has files open in it' : null
	}
}

/** Worktrees a person should review; removing one can lose uncommitted work, so this only reports. */
async function findReviewableWorktrees(repoRoot: string): Promise<string[]> {
	const agentRoot = join(await realpath(repoRoot), AGENT_WORKTREES_DIRECTORY)
	const goneBranches = new Set(
		(
			await output([
				'git',
				'-C',
				repoRoot,
				'for-each-ref',
				'--format=%(refname:short)\t%(upstream:track)',
				'refs/heads',
			])
		)
			.filter(([, track]) => track === '[gone]')
			.map(([branch]) => branch!),
	)
	const lines: string[] = []
	// Prunable records are pruned by the safe tier, and agent worktrees are planned by planWorktreeRemovals.
	for (const { path, branch, prunable } of await listGitWorktrees(repoRoot)) {
		if (!branch || prunable || path.startsWith(`${agentRoot}/`)) continue
		const reason = goneBranches.has(branch)
			? 'upstream branch deleted'
			: (await isInMain(repoRoot, branch))
				? 'no commits beyond main'
				: null
		if (reason)
			lines.push(`${path} [${branch}]: ${reason}. Remove with: scripts/cleanup_worktree.sh ${basename(path)}`)
	}
	return lines
}

async function main() {
	const { values } = parseArgs({
		options: {
			apply: { type: 'boolean', default: false },
			deep: { type: 'boolean', default: false },
			help: { type: 'boolean', short: 'h', default: false },
		},
	})
	if (values.help) return void console.log(HELP)

	const repoRoot = resolve(import.meta.dirname, '..')
	const layout: HostLayout = { repoRoot, home: homedir(), now: Date.now() }
	const registryPath = process.env.DEVSTACK_REGISTRY_PATH ?? join(layout.home, '.openlayer', 'dev', 'default.json')

	const registry = await readRegistry(registryPath)
	const docker = await planDockerRemovals(registry)
	const worktrees = await planWorktreeRemovals(
		layout,
		docker === 'docker-unavailable' ? null : { registry, registryPath, runningProjects: docker.runningProjects },
	)
	const planned = [
		...(await planFileRemovals(layout)),
		...(docker === 'docker-unavailable' ? [] : docker.removals),
		// Tool removals prune stale worktree records, which frees their branches for the worktree removals.
		...(await planToolRemovals(layout)),
		...worktrees.removals,
	]
	const selected = planned
		.filter((removal) => values.deep || removal.tier === 'safe')
		.sort((left, right) => (left.tier === right.tier ? 0 : left.tier === 'safe' ? -1 : 1))
	const skippedDeep = planned.length - selected.length

	for (const removal of selected) {
		console.log(`${removal.tier.padEnd(4)}  ${formatBytes(removal.bytes).padStart(9)}  ${removal.label}`)
	}
	const total = selected.reduce((sum, removal) => sum + removal.bytes, 0)
	console.log(selected.length ? `\nTotal: ${formatBytes(total)} in ${selected.length} item(s)` : 'Nothing to clean.')
	if (docker === 'docker-unavailable') console.log('Docker is not running, so Docker resources were not checked.')
	if (skippedDeep) console.log(`${skippedDeep} deep-tier item(s) hidden. Add --deep to include them.`)

	if (worktrees.kept.length) console.log(`\nAgent leftovers kept:\n${worktrees.kept.map((l) => `  ${l}`).join('\n')}`)
	const reviewable = await findReviewableWorktrees(repoRoot)
	if (reviewable.length)
		console.log(`\nWorktrees to review (not removed):\n${reviewable.map((l) => `  ${l}`).join('\n')}`)

	if (!values.apply) {
		if (selected.length) console.log('\nDry run: nothing was deleted. Add --apply to delete the items above.')
		return
	}

	let failures = 0
	for (const removal of selected) {
		try {
			await removal.remove()
		} catch (error) {
			failures++
			console.error(`Could not remove ${removal.label}: ${error instanceof Error ? error.message : error}`)
		}
	}
	console.log(`\nRemoved ${selected.length - failures} of ${selected.length} item(s).`)
	if (failures) process.exitCode = 1
}

async function listDirectories(directory: string): Promise<string[]> {
	const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
	return entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => join(directory, entry.name))
		.sort()
}

async function listFiles(directory: string): Promise<{ path: string; size: number; mtimeMs: number }[]> {
	const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => [])
	const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
	return Promise.all(files.map(async (path) => ({ path, ...(await stat(path)) })))
}

async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		() => false,
	)
}

async function diskUsage(path: string): Promise<number> {
	const [kilobytes] = (await output(['du', '-sk', path]))[0] ?? []
	return Number(kilobytes ?? 0) * 1024
}

async function dockerVolumeSizes(): Promise<Map<string, number>> {
	const rows = await output(['docker', 'system', 'df', '-v', '--format', '{{json .Volumes}}'])
	const volumes: { Name: string; Size: string }[] = JSON.parse(rows[0]?.join('\t') || '[]')
	return new Map(volumes.map((volume) => [volume.Name, parseDockerSize(volume.Size)]))
}

export function parseDockerSize(size: string): number {
	const match = size.match(/^([\d.]+)\s*([KMGT]?B)$/)
	if (!match) return 0
	const units = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 } as const
	return Number(match[1]) * units[match[2] as keyof typeof units]
}

function formatBytes(bytes: number): string {
	if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
	if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
	return `${Math.round(bytes / 1e3)} KB`
}

function displayPath(path: string, { repoRoot, home }: HostLayout): string {
	if (path.startsWith(`${repoRoot}/`)) return relative(repoRoot, path)
	return path.startsWith(`${home}/`) ? `~/${relative(home, path)}` : path
}

function run(
	command: string[],
	options: { env?: NodeJS.ProcessEnv } = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	const [file, ...args] = command
	return new Promise((resolve) =>
		execFile(file!, args, { maxBuffer: 256 * 1024 * 1024, ...options }, (error, stdout, stderr) =>
			resolve({ exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr }),
		),
	)
}

async function mustRun(command: string[]): Promise<void> {
	const result = await run(command)
	if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `${command.join(' ')} exited ${result.exitCode}`)
}

async function gitFiles(repoRoot: string, ...args: string[]): Promise<string[]> {
	const result = await run(['git', '-C', repoRoot, ...args])
	if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `git ${args.join(' ')} failed`)
	return result.stdout.split('\n').filter(Boolean)
}

/** Tab-separated rows of a command's stdout; a failing command yields no rows. */
async function output(command: string[]): Promise<string[][]> {
	const result = await run(command)
	if (result.exitCode !== 0) return []
	return result.stdout
		.split('\n')
		.filter(Boolean)
		.map((line) => line.split('\t'))
}

if (import.meta.main) await main()
