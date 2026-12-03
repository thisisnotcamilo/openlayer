import { execFileSync } from 'node:child_process'
import {
	closeSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { afterEach, describe, expect, test } from 'vitest'

import type { DevstackRegistry, StackRecord } from '../apps/devstack/src/lib/registry'
import {
	parseDockerSize,
	planFileRemovals,
	planWorktreeRemovals,
	selectOrphanProjects,
	type StackState,
} from './clean-host'

const NOW = Date.parse('2026-11-17T12:00:00Z')
const DAY_MS = 24 * 60 * 60 * 1000

const fixtureRoots: string[] = []
afterEach(() => {
	for (const root of fixtureRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function createHost() {
	const root = mkdtempSync(join(tmpdir(), 'clean-host-'))
	fixtureRoots.push(root)
	const repoRoot = join(root, 'repo')
	const home = join(root, 'home')
	const write = (path: string, ageDays: number, contents = 'x') => {
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, contents)
		const time = new Date(NOW - ageDays * DAY_MS)
		utimesSync(path, time, time)
		// Setting a file's time bumps its directory, so restamp each parent up to the root.
		for (let dir = dirname(path); dir.startsWith(root) && dir !== root; dir = dirname(dir))
			utimesSync(dir, time, time)
		return path
	}
	// A real checkout with the repository's own ignore rules, since removal inside it goes through git.
	const git = (...args: string[]) => execFileSync('git', ['-C', repoRoot, ...args], { stdio: 'ignore' })
	const track = (...paths: string[]) => {
		for (const path of paths) {
			mkdirSync(dirname(join(repoRoot, path)), { recursive: true })
			copyFileSync(resolve(path), join(repoRoot, path))
		}
		git('init', '--quiet')
		git('add', '--force', ...paths)
		git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '-m', 'fixture')
	}
	return { repoRoot, home, write, track }
}

describe('planFileRemovals', () => {
	test('selects only cheap leftovers for the safe tier and rebuildable outputs for the deep tier', async () => {
		// Given a checkout with a compile leftover, build outputs, and a Cargo target with a fresh cross-compiled profile,
		// and a log directory with old, fresh, and empty logs
		const { repoRoot, home, write, track } = createHost()
		track('.gitignore', 'apps/openlayer-native/.gitignore', 'apps/openlayer-native/bin/.gitignore')
		const leftover = write(join(repoRoot, 'apps/openlayer-daemon/.c0ab8561-00000000.bun-build'), 0)
		write(join(repoRoot, 'apps/openlayer-daemon/src/daemon.ts'), 0)
		write(join(repoRoot, 'apps/openlayer-ui/dist/index.html'), 0)
		write(join(repoRoot, 'apps/openlayer-native/bin/openlayerd'), 0)
		write(join(repoRoot, 'apps/openlayer-native/target/debug/openlayer'), 10)
		write(join(repoRoot, 'apps/openlayer-native/target/aarch64-apple-darwin/release/openlayer'), 2)
		const logs = join(home, '.openlayer/openlayer/logs')
		write(join(logs, 'stack-a/old.jsonl'), 8)
		write(join(logs, 'empty-yesterday.jsonl'), 2, '')
		write(join(logs, 'empty-just-now.jsonl'), 0, '')
		write(join(logs, 'fresh.jsonl'), 1)

		// When the cleanup is planned
		const removals = await planFileRemovals({ repoRoot, home, now: NOW })
		const byTier = (tier: string) =>
			removals.filter((removal) => removal.tier === tier).map((removal) => removal.label)

		// Then the safe tier holds the leftover and the two stale logs, but not the fresh or just-emptied ones
		expect(byTier('safe')).toEqual([
			'apps/openlayer-daemon/.c0ab8561-00000000.bun-build',
			'2 stale or empty log file(s) in ~/.openlayer/openlayer/logs',
		])
		// And the deep tier holds build outputs and the whole Cargo target, however recently it was built
		expect(byTier('deep')).toEqual([
			'apps/openlayer-ui/dist',
			'apps/openlayer-native/bin',
			'apps/openlayer-native/target',
		])

		// When the safe tier is applied
		for (const removal of removals.filter((r) => r.tier === 'safe')) await removal.remove()

		// Then the leftover and stale logs are gone, source and fresh logs remain, and a second plan has no safe items
		expect(existsSync(leftover)).toBe(false)
		expect(existsSync(join(logs, 'stack-a/old.jsonl'))).toBe(false)
		expect(existsSync(join(logs, 'empty-just-now.jsonl'))).toBe(true)
		expect(existsSync(join(logs, 'fresh.jsonl'))).toBe(true)
		expect(existsSync(join(repoRoot, 'apps/openlayer-daemon/src/daemon.ts'))).toBe(true)
		const replanned = await planFileRemovals({ repoRoot, home, now: NOW })
		expect(replanned.filter((removal) => removal.tier === 'safe')).toEqual([])

		// When the deep tier is applied
		for (const removal of replanned) await removal.remove()

		// Then build outputs are gone, but the tracked file that keeps bin/ in the repository survives
		expect(existsSync(join(repoRoot, 'apps/openlayer-ui/dist'))).toBe(false)
		expect(existsSync(join(repoRoot, 'apps/openlayer-native/bin/openlayerd'))).toBe(false)
		expect(existsSync(join(repoRoot, 'apps/openlayer-native/bin/.gitignore'))).toBe(true)
		expect(existsSync(join(repoRoot, 'apps/openlayer-native/target'))).toBe(false)
	})

	test('plans nothing on a host that has never built or logged', async () => {
		// Given an empty checkout and home directory
		const { repoRoot, home } = createHost()

		// When the cleanup is planned, then nothing is selected
		expect(await planFileRemovals({ repoRoot, home, now: NOW })).toEqual([])
	})
})

/** A real repository on main with agent worktrees under .claude/worktrees, built with the same git commands agents use. */
function createAgentRepository() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'clean-host-worktrees-')))
	fixtureRoots.push(root)
	const repoRoot = join(root, 'repo')
	mkdirSync(repoRoot)
	const env = {
		...process.env,
		GIT_AUTHOR_NAME: 'fixture',
		GIT_AUTHOR_EMAIL: 'fixture@example.test',
		GIT_COMMITTER_NAME: 'fixture',
		GIT_COMMITTER_EMAIL: 'fixture@example.test',
	}
	const git = (cwd: string, ...args: string[]) =>
		execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
	const commit = (cwd: string, file: string, contents: string) => {
		mkdirSync(dirname(join(cwd, file)), { recursive: true })
		writeFileSync(join(cwd, file), contents)
		git(cwd, 'add', file)
		git(cwd, 'commit', '--quiet', '-m', `change ${file}`)
		return git(cwd, 'rev-parse', 'HEAD').trim()
	}
	git(repoRoot, 'init', '--quiet', '--initial-branch=main')
	commit(repoRoot, '.gitignore', 'node_modules/\n')
	commit(repoRoot, 'src/app.ts', 'export const app = 1\n')
	const addWorktree = (name: string) => {
		const path = join(repoRoot, '.claude', 'worktrees', name)
		git(repoRoot, 'worktree', 'add', '--quiet', '-b', `worktree-${name}`, path, 'main')
		return path
	}
	/** The state found on a real host: the checkout is still on disk, but git lost its worktree record. */
	const orphan = (name: string) => {
		const path = addWorktree(name)
		rmSync(join(repoRoot, '.git', 'worktrees', name), { recursive: true, force: true })
		return path
	}
	const branches = () =>
		git(repoRoot, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean)
	return { root, repoRoot, git, commit, addWorktree, orphan, branches }
}

describe('planWorktreeRemovals', () => {
	test('removes agent leftovers whose work main already holds and keeps each one that would lose work', async () => {
		// Given an agent worktree merged into main, one rebased into main under new commit ids, and one left unmerged
		const repo = createAgentRepository()
		const merged = repo.addWorktree('agent-merged')
		repo.commit(merged, 'src/merged.ts', 'merged\n')
		repo.git(repo.repoRoot, 'merge', '--quiet', '--ff-only', 'worktree-agent-merged')
		const rebased = repo.addWorktree('agent-rebased')
		const rebasedCommit = repo.commit(rebased, 'src/rebased.ts', 'rebased\n')
		repo.commit(repo.repoRoot, 'src/other.ts', 'other\n')
		repo.git(repo.repoRoot, 'cherry-pick', rebasedCommit)
		repo.git(repo.repoRoot, 'worktree', 'remove', rebased)
		const unmerged = repo.addWorktree('agent-unmerged')
		repo.commit(unmerged, 'src/unmerged.ts', 'unmerged\n')
		// And a merged agent worktree with a file the agent never committed
		const dirty = repo.addWorktree('agent-dirty')
		writeFileSync(join(dirty, 'notes.md'), 'draft\n')
		// And two checkouts git no longer tracks: one whose files are all in history, plus ignored files and a symlink,
		// and one holding a file no commit has
		const recorded = repo.orphan('agent-recorded')
		mkdirSync(join(recorded, 'node_modules'))
		writeFileSync(join(recorded, 'node_modules/cache.js'), 'ignored\n')
		symlinkSync('src/app.ts', join(recorded, 'link-to-app'))
		// The same symlink was once committed to main, so history holds its link text
		symlinkSync('src/app.ts', join(repo.repoRoot, 'link-to-app'))
		repo.git(repo.repoRoot, 'add', 'link-to-app')
		repo.git(repo.repoRoot, 'commit', '--quiet', '-m', 'add link')
		repo.git(repo.repoRoot, 'rm', '--quiet', 'link-to-app')
		repo.git(repo.repoRoot, 'commit', '--quiet', '-m', 'drop link')
		const unique = repo.orphan('agent-unique')
		writeFileSync(join(unique, 'src/app.ts'), 'export const app = 2\n')
		// And a merged branch that is not an agent's, and devstacks whose worktrees are gone, one of them running
		repo.git(repo.repoRoot, 'branch', 'feature-merged', 'main')
		const stack = (id: string) => ({
			id,
			worktreePath: join(repo.root, 'gone', id),
			composeProject: `devstk-${id}`,
		})
		const stacks: StackState = {
			registry: {
				version: 1,
				stacks: { idle: stack('idle'), busy: stack('busy') } as unknown as DevstackRegistry['stacks'],
			},
			registryPath: join(repo.root, 'registry.json'),
			runningProjects: new Set(['devstk-busy']),
		}

		// When the cleanup is planned
		const plan = await planWorktreeRemovals({ repoRoot: repo.repoRoot, home: repo.root, now: NOW }, stacks)

		// Then only the leftovers whose work main already holds are selected, all in the safe tier
		expect(plan.removals.map((removal) => [removal.tier, removal.label])).toEqual([
			['safe', 'agent worktree .claude/worktrees/agent-merged [worktree-agent-merged], its branch'],
			['safe', 'agent checkout .claude/worktrees/agent-recorded (no git worktree record)'],
			['safe', 'branch worktree-agent-rebased (all commits in main)'],
			['safe', 'branch worktree-agent-recorded (all commits in main)'],
			['safe', 'branch worktree-agent-unique (all commits in main)'],
			['safe', 'devstack idle (worktree ~/gone/idle is gone)'],
		])
		// And every leftover that would lose work, or is running, is kept with its reason
		expect(plan.kept).toEqual([
			'.claude/worktrees/agent-dirty [worktree-agent-dirty]: uncommitted or untracked changes',
			'.claude/worktrees/agent-unmerged [worktree-agent-unmerged]: branch has commits not in main',
			'.claude/worktrees/agent-unique (no git worktree record): 1 file(s) not in git history: src/app.ts',
			`devstack busy: worktree ${join(repo.root, 'gone', 'busy')} is gone, but its containers are running`,
		])

		// When every removal except the devstack teardown is applied
		for (const removal of plan.removals.filter((r) => !r.label.startsWith('devstack'))) await removal.remove()

		// Then the merged worktree, the recorded checkout, and the merged agent branches are gone
		expect(existsSync(merged)).toBe(false)
		expect(existsSync(recorded)).toBe(false)
		expect(repo.branches()).toEqual(['feature-merged', 'main', 'worktree-agent-dirty', 'worktree-agent-unmerged'])
		// And the kept checkouts still hold their work
		expect(existsSync(join(dirty, 'notes.md'))).toBe(true)
		expect(existsSync(join(unique, 'src/app.ts'))).toBe(true)
	})

	test('keeps a checkout a process has a file open in', async () => {
		// Given a checkout git no longer tracks whose files are all in history, with one file held open
		const repo = createAgentRepository()
		const checkout = repo.orphan('agent-open')
		const handle = openSync(join(checkout, 'src/app.ts'), 'r')

		try {
			// When the cleanup is planned without Docker
			const plan = await planWorktreeRemovals({ repoRoot: repo.repoRoot, home: repo.root, now: NOW }, null)

			// Then the checkout is kept because it is in use
			expect(plan.kept).toEqual([
				'.claude/worktrees/agent-open (no git worktree record): a process has files open in it',
			])
			expect(plan.removals.map((removal) => removal.label)).toEqual([
				'branch worktree-agent-open (all commits in main)',
			])
		} finally {
			closeSync(handle)
		}
	})
})

describe('selectOrphanProjects', () => {
	test('flags devstack projects missing from the registry and leaves registered and foreign projects alone', () => {
		// Given a registry with one stack that has test services
		const stack = { composeProject: 'devstk-alpha', testServices: { composeProject: 'devstk-alpha-test' } }
		const registry = { version: 1, stacks: { alpha: stack as unknown as StackRecord } } satisfies DevstackRegistry

		// When Docker reports registered, removed, and unrelated compose projects
		const orphans = selectOrphanProjects(
			['devstk-alpha', 'devstk-alpha-test', 'devstk-removed', 'devstk-removed-test', 'zxmap', 'openlayer-test'],
			registry,
		)

		// Then only the removed stack's projects are orphans
		expect([...orphans].sort()).toEqual(['devstk-removed', 'devstk-removed-test'])
	})
})

describe('parseDockerSize', () => {
	test('reads the decimal units docker system df prints', () => {
		expect(parseDockerSize('1.5GB')).toBe(1.5e9)
		expect(parseDockerSize('48.2MB')).toBe(48.2e6)
		expect(parseDockerSize('0B')).toBe(0)
		expect(parseDockerSize('N/A')).toBe(0)
	})
})
