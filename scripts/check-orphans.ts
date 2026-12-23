#!/usr/bin/env bun
// Reports code nothing ships: knip's unused files, dependencies, and exports, plus workspaces that no
// deployable root reaches through package.json edges. Exits 1 on any finding.

const REACHABILITY_ROOTS = [
	'openlayer-api',
	'openlayer-electric-proxy',
	'openlayer-ui',
	'openlayer-native',
	'openlayer-daemon',
	'cli',
	'openlayer-migrator',
	'devstack',
	// Installed into Claude Code from .claude-plugin/marketplace.json, so nothing depends on it.
	'claude-code-openlayer',
	// Run by bun run test:e2e against a devstack; nothing ships it.
	'openlayer-e2e',
	// The Rust terminal client; cargo builds it, so no package.json edge reaches it.
	'openlayer-tui',
	// The terminal client's render crate; cargo links it, so no package.json edge reaches it.
	'openlayer-render-rs',
].map((name) => `@openlayer/${name}`)

const EDGE_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

export interface WorkspaceManifest {
	name: string
	directory: string
	dependencyNames: string[]
}

export function findUnreachedWorkspaces(workspaces: WorkspaceManifest[], roots: string[]): WorkspaceManifest[] {
	const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]))
	const missingRoots = roots.filter((root) => !byName.has(root))
	if (missingRoots.length > 0) throw new Error(`reachability roots are not workspaces: ${missingRoots.join(', ')}`)
	const reached = new Set<string>()
	const pending = [...roots]
	for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
		if (reached.has(name)) continue
		reached.add(name)
		pending.push(...(byName.get(name)?.dependencyNames.filter((dependency) => byName.has(dependency)) ?? []))
	}
	return workspaces.filter((workspace) => !reached.has(workspace.name))
}

async function readWorkspaces(repoRoot: string): Promise<WorkspaceManifest[]> {
	const workspaces: WorkspaceManifest[] = []
	for await (const path of new Bun.Glob('{apps,packages,contracts,vendor}/*/package.json').scan({ cwd: repoRoot })) {
		const manifest = await Bun.file(`${repoRoot}/${path}`).json()
		workspaces.push({
			name: manifest.name,
			directory: path.slice(0, -'/package.json'.length),
			dependencyNames: EDGE_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})),
		})
	}
	return workspaces.sort((a, b) => a.directory.localeCompare(b.directory))
}

type KnipIssueRow = { file: string } & Record<string, unknown>

async function runKnip(repoRoot: string): Promise<KnipIssueRow[]> {
	const child = Bun.spawn(['bunx', 'knip', '--reporter', 'json', '--no-progress'], {
		cwd: repoRoot,
		stdout: 'pipe',
		stderr: 'pipe',
		// knip evaluates vite.config.ts and drizzle.config.ts, and drizzle.config.ts throws without a database URL; any value loads them.
		env: {
			VITE_PUBLIC_OPENLAYER_API_ORIGIN: 'https://api.knip.invalid',
			VITE_PUBLIC_SYNC_ORIGIN: 'https://sync.knip.invalid',
			DATABASE_URL: 'postgresql://knip.invalid/knip',
			...process.env,
			// knip also evaluates the native wdio.conf.ts, which deletes saved e2e sign-ins unless this is set.
			OPENLAYER_E2E_KEEP_SESSIONS: '1',
		},
	})
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	// knip exits 1 when it finds issues and 2 when it cannot run.
	if (exitCode > 1 || !stdout.trim().startsWith('{')) {
		throw new Error(`knip failed (exit ${exitCode}):\n${stderr}`)
	}
	return JSON.parse(stdout).issues
}

function countIssue(value: unknown): number {
	if (Array.isArray(value)) return value.length
	if (value !== null && typeof value === 'object')
		return Object.values(value).reduce((sum, v) => sum + countIssue(v), 0)
	return 0
}

function summarizeKnip(rows: KnipIssueRow[]) {
	const byCategory = new Map<string, number>()
	const byWorkspace = new Map<string, number>()
	for (const row of rows) {
		const workspace = row.file.split('/').slice(0, 2).join('/')
		for (const [category, value] of Object.entries(row)) {
			const count = countIssue(value)
			if (count === 0) continue
			byCategory.set(category, (byCategory.get(category) ?? 0) + count)
			byWorkspace.set(workspace, (byWorkspace.get(workspace) ?? 0) + count)
		}
	}
	return { byCategory, byWorkspace }
}

if (import.meta.main) {
	const repoRoot = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
	const unreached = findUnreachedWorkspaces(await readWorkspaces(repoRoot), REACHABILITY_ROOTS)
	const { byCategory, byWorkspace } = summarizeKnip(await runKnip(repoRoot))
	const knipTotal = [...byCategory.values()].reduce((sum, count) => sum + count, 0)

	console.log(`knip: ${knipTotal} issues`)
	for (const [category, count] of [...byCategory].sort((a, b) => b[1] - a[1])) console.log(`  ${category}: ${count}`)
	if (knipTotal > 0) {
		console.log('  top workspaces:')
		for (const [workspace, count] of [...byWorkspace].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
			console.log(`    ${workspace}: ${count}`)
		}
		console.log('  details: bunx knip')
	}
	console.log(`unreached workspaces (roots: ${REACHABILITY_ROOTS.length}): ${unreached.length}`)
	for (const workspace of unreached) console.log(`  ${workspace.directory} (${workspace.name})`)

	const orphanCount = knipTotal + unreached.length
	console.log(orphanCount === 0 ? 'check-orphans: passed' : `check-orphans: failed, ${orphanCount} orphans`)
	process.exit(orphanCount === 0 ? 0 : 1)
}
