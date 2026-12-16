// Client surface inventory for openlayer-tui (gate 1).
// Enumerates Electric proxy routes and UI-side oRPC procedures from source, joins them and the
// hand-listed web rules against classification.json, and prints the inventory as markdown.
// Exits 1 when a surface is unclassified, a classified surface no longer exists, an entry is
// malformed, or "covered" and the Rust client disagree: a covered row must be built (its shape
// followed by `Route`, its procedure called from api.rs, its rule's `rust` symbol reached from
// production code) unless it is `planned`, and a planned row must not be built yet.
//
// Usage: bun inventory.ts [--repo <path>] [--base <ref, default HEAD>] [--head <ref>] > inventory.md
//        bun inventory.ts --gate <A|B>   fails while any row of that slice is still planned
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { clientCalls, loadRustSources, pathLiterals, symbolProblem } from './rust-sources'

const args = process.argv.slice(2)
const flag = (name: string, fallback: string) => {
	const i = args.indexOf(name)
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const repo = path.resolve(flag('--repo', path.join(import.meta.dir, '../../../..')))
// The committed inventory must depend only on the checked-out commit, not on how fresh a local main is.
const baseRef = flag('--base', 'HEAD')
const headRef = flag('--head', 'HEAD')
const classificationPath = path.join(import.meta.dir, 'classification.json')
const gateSlice = args.includes('--gate') ? flag('--gate', '') : undefined
if (gateSlice !== undefined && gateSlice !== 'A' && gateSlice !== 'B') throw new Error('--gate takes A or B')

// The root resolves TypeScript 7, which has no JS compiler API; take the first workspace whose copy has one.
// shortcut: depends on some workspace still pinning TypeScript 5; switch to oxc-parser if none does.
const ts: typeof import('typescript') = (() => {
	for (const from of ['.', 'packages/ai', 'apps/openlayer-claude-code-plugin', 'apps/openlayer-native']) {
		try {
			const candidate = createRequire(path.join(repo, from, 'package.json'))('typescript')
			if (typeof candidate.createSourceFile === 'function') return candidate
		} catch {}
	}
	throw new Error('no workspace resolves a TypeScript with the compiler API')
})()

const git = (...gitArgs: string[]) => execFileSync('git', ['-C', repo, ...gitArgs], { encoding: 'utf8' })
const showAt = (ref: string, file: string): string | undefined => {
	try {
		return git('show', `${ref}:${file}`)
	} catch {
		return undefined
	}
}

// ---------- Electric proxy routes ----------

type Audience = 'user' | 'daemon' | 'user-or-daemon' | 'public-share-key'
function audienceOf(handlerText: string, appUserOnly: boolean): Audience {
	if (handlerText.includes('x-share-key')) return 'public-share-key'
	if (handlerText.includes('daemonCredentialsOnly')) return 'daemon'
	if (handlerText.includes('userCredentialsOnly') || appUserOnly || handlerText.includes('auth.hostId) return'))
		return 'user'
	return 'user-or-daemon'
}

type Route = {
	id: string
	kind: 'shape' | 'stream'
	table: string | undefined
	audience: Audience
	columnSubset: boolean
	file: string
}

const PROXY = 'apps/openlayer-electric-proxy/src'

function parse(text: string, name: string) {
	return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
}

function walk(node: import('typescript').Node, visit: (n: import('typescript').Node) => void) {
	visit(node)
	node.forEachChild((child) => walk(child, visit))
}

function importsOf(sf: import('typescript').SourceFile): Map<string, string> {
	const out = new Map<string, string>()
	for (const stmt of sf.statements) {
		if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
		const bindings = stmt.importClause?.namedBindings
		if (bindings && ts.isNamedImports(bindings))
			for (const el of bindings.elements) out.set(el.name.text, stmt.moduleSpecifier.text)
	}
	return out
}

// `@openlayer/<pkg>/<sub>` maps to packages/<pkg>/src/<sub>.ts in this monorepo.
function workspaceFile(specifier: string): string | undefined {
	const m = /^@openlayer\/([^/]+)\/(.+)$/.exec(specifier)
	return m ? `packages/${m[1]}/src/${m[2]}.ts` : undefined
}

function exportedStringConst(ref: string, specifier: string, name: string): string | undefined {
	const file = workspaceFile(specifier)
	const text = file && showAt(ref, file)
	return text ? new RegExp(`export const ${name}\\s*=\\s*'([^']+)'`).exec(text)?.[1] : undefined
}

function sqlTableName(ref: string, specifier: string, ident: string): string {
	const file = workspaceFile(specifier)
	const text = file && showAt(ref, file)
	const name = text && new RegExp(`export const ${ident}\\s*=\\s*pg(?:Table|View)\\(\\s*'([^']+)'`).exec(text)?.[1]
	if (!name) throw new Error(`cannot resolve the SQL name of ${ident} from ${specifier} at ${ref}`)
	return name
}

function unwrap(expr: import('typescript').Expression): import('typescript').Expression {
	let e = expr
	while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression
	return e
}

function routesInFile(ref: string, file: string, mount: string, options: Record<string, boolean>): Route[] {
	const text = showAt(ref, `${PROXY}/routes/${file}`)
	if (!text) throw new Error(`${PROXY}/routes/${file} is missing at ${ref}`)
	const sf = parse(text, file)
	const imports = importsOf(sf)
	const consts = new Map<string, import('typescript').Expression>()
	walk(sf, (n) => {
		if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer)
			consts.set(n.name.text, n.initializer)
	})
	const appUserOnly = /app\.use\(\s*userCredentialsOnly\s*\)/.test(text)
	const kind = file === 'streams.ts' || file === 'response-editor-collaboration.ts' ? 'stream' : 'shape'
	const tableOf = (ident: string | undefined) => {
		const spec = ident ? imports.get(ident) : undefined
		return ident && spec?.startsWith('@openlayer/db/tables/') ? sqlTableName(ref, spec, ident) : undefined
	}

	const out: Route[] = []
	walk(sf, (n) => {
		if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return
		if (n.expression.expression.getText(sf) !== 'app') return
		if (!['all', 'get', 'post', 'put'].includes(n.expression.name.text)) return
		const [first, ...rest] = n.arguments
		if (!first) return
		for (let p = n.parent; p; p = p.parent) {
			if (!ts.isIfStatement(p)) continue
			const gate = /options\.(\w+)\s*!==\s*false/.exec(p.expression.getText(sf))?.[1]
			if (gate && options[gate] === false) return
		}
		const handlerText = rest.map((a) => a.getText(sf)).join('\n')
		const audience = audienceOf(handlerText, appUserOnly)
		const columnSubset = /searchParams\.set\(\s*'columns'/.test(handlerText)
		const literalTable = tableOf(/getTableName\((\w+)\)/.exec(handlerText)?.[1])

		const emit = (p: string, table: string | undefined) => {
			if (p.endsWith('/*')) return
			out.push({ id: `${mount}${p}`.replace(/\/+/g, '/'), kind, table, audience, columnSubset, file })
		}

		const arg = unwrap(first)
		if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return emit(arg.text, literalTable)
		if (ts.isTemplateExpression(arg)) return // `${path}/*` wildcard twins of a listed route
		if (!ts.isIdentifier(arg)) throw new Error(`${file}: unhandled route argument ${arg.getText(sf)}`)

		const name = arg.text
		const imported = imports.get(name)
		if (imported) {
			const value = exportedStringConst(ref, imported, name)
			if (!value) throw new Error(`${file}: cannot resolve ${name} from ${imported}`)
			return emit(value, literalTable)
		}
		const local = consts.get(name)
		if (local && ts.isStringLiteral(unwrap(local)))
			return emit((unwrap(local) as import('typescript').StringLiteral).text, literalTable)

		// `for (const [..., path, table, ...] of tuples)`: expand every tuple.
		for (let p = n.parent; p; p = p.parent) {
			if (!ts.isForOfStatement(p)) continue
			const decl = ts.isVariableDeclarationList(p.initializer) ? p.initializer.declarations[0] : undefined
			if (!decl || !ts.isArrayBindingPattern(decl.name)) continue
			const index = decl.name.elements.findIndex(
				(el) => ts.isBindingElement(el) && ts.isIdentifier(el.name) && el.name.text === name,
			)
			if (index < 0) continue
			const source = ts.isIdentifier(p.expression) ? consts.get(p.expression.text) : p.expression
			const list = source && unwrap(source)
			if (!list || !ts.isArrayLiteralExpression(list)) throw new Error(`${file}: cannot expand ${name}`)
			for (const tuple of list.elements) {
				const t = unwrap(tuple)
				if (!ts.isArrayLiteralExpression(t)) continue
				const pathEl = t.elements[index]
				if (!pathEl || !ts.isStringLiteral(pathEl)) throw new Error(`${file}: tuple path is not a literal`)
				const tableIdent = t.elements.find(
					(el) => ts.isIdentifier(el) && imports.get(el.text)?.startsWith('@openlayer/db/tables/'),
				)
				emit(pathEl.text, tableOf(tableIdent?.getText(sf)))
			}
			return
		}
		throw new Error(`${file}: cannot resolve route path ${name}`)
	})
	return out
}

function proxyRoutes(ref: string): Route[] {
	const server = showAt(ref, `${PROXY}/server.ts`)
	if (!server) throw new Error(`${PROXY}/server.ts is missing at ${ref}`)
	const sf = parse(server, 'server.ts')
	const imports = importsOf(sf)
	const creations = new Map<string, import('typescript').CallExpression>()
	walk(sf, (n) => {
		if (
			ts.isVariableDeclaration(n) &&
			ts.isIdentifier(n.name) &&
			n.initializer &&
			ts.isCallExpression(n.initializer)
		)
			creations.set(n.name.text, n.initializer)
	})
	const out: Route[] = []
	walk(sf, (n) => {
		if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return
		if (n.expression.name.text !== 'route') return
		const [mountArg, appArg] = n.arguments
		if (!mountArg || !ts.isStringLiteral(mountArg) || !appArg) return
		const call = ts.isIdentifier(appArg)
			? creations.get(appArg.text)
			: ts.isCallExpression(appArg)
				? appArg
				: undefined
		if (!call || !ts.isIdentifier(call.expression))
			throw new Error(`server.ts: cannot resolve mounted app ${appArg.getText(sf)}`)
		const spec = imports.get(call.expression.text)
		if (!spec?.startsWith('./routes/')) throw new Error(`server.ts: ${call.expression.text} is not from ./routes`)
		const options: Record<string, boolean> = {}
		const opts = call.arguments[1]
		if (opts && ts.isObjectLiteralExpression(opts))
			for (const prop of opts.properties)
				if (ts.isPropertyAssignment(prop) && prop.initializer.kind === ts.SyntaxKind.FalseKeyword)
					options[prop.name.getText(sf)] = false
		out.push(...routesInFile(ref, `${spec.slice('./routes/'.length)}.ts`, mountArg.text, options))
	})
	return out
}

// ---------- oRPC procedures ----------

type Procedure = { id: string; method: string; path: string }

function procedures(contract: Record<string, unknown>, prefix: string[] = []): Procedure[] {
	return Object.entries(contract).flatMap(([key, value]) => {
		const at = [...prefix, key]
		if (value && typeof value === 'object' && '~orpc' in value) {
			const route = (value as { '~orpc': { route?: { method?: string; path?: string } } })['~orpc'].route ?? {}
			return [{ id: at.join('.'), method: route.method ?? 'POST', path: route.path ?? '' }]
		}
		return value && typeof value === 'object' ? procedures(value as Record<string, unknown>, at) : []
	})
}

// ---------- evidence: who reads or calls each surface today ----------

function sourceFiles(dir: string): string[] {
	if (!existsSync(dir)) return []
	return readdirSync(dir).flatMap((entry) => {
		const full = path.join(dir, entry)
		if (entry === 'node_modules' || entry === 'routeTree.gen.ts') return []
		if (statSync(full).isDirectory()) return sourceFiles(full)
		return /\.(ts|tsx|rs)$/.test(entry) && !/\.(test|stories|spec)\.tsx?$/.test(entry) ? [full] : []
	})
}
const uiSources = [
	...sourceFiles(path.join(repo, 'apps/openlayer-ui/src')),
	...sourceFiles(path.join(repo, 'packages/ui/src')),
].map((f) => [path.relative(repo, f), readFileSync(f, 'utf8')] as const)
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const uiFilesMatching = (re: RegExp) => uiSources.filter(([, text]) => re.test(text)).length

// Route ids the web reads: collections declare `routePath` (+ `routeVersion`, default 2); streams and
// one-off collections build `${SYNC_ORIGIN}/...` URLs. Template slots match one path segment.
const webReadPatterns = uiSources.flatMap(([, text]) => {
	const found: string[][] = []
	const routePath = /routePath:\s*'([^']+)'/.exec(text)?.[1]
	if (routePath) found.push(`/v${/routeVersion:\s*(\d+)/.exec(text)?.[1] ?? '2'}${routePath}`.split('/'))
	for (const m of text.matchAll(/\$\{SYNC_ORIGIN\}(\/[^`?]*)/g))
		found.push(m[1].replace(/\$\{[^}]*\}/g, '*').split('/'))
	return found
})
const webReads = (id: string) => {
	const segs = id.split('/')
	return webReadPatterns.some((p) => p.length === segs.length && p.every((seg, i) => seg === '*' || seg === segs[i]))
}

const codegen = readFileSync(path.join(repo, 'packages/openlayer-client-rs/codegen/generate-openapi.ts'), 'utf8')
const rustOperations = new Set(
	[...(/const OPERATIONS = new Set\(\[([\s\S]*?)\]\)/.exec(codegen)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(
		(m) => m[1],
	),
)
if (rustOperations.size === 0) throw new Error('cannot read OPERATIONS from codegen/generate-openapi.ts')

// What the Rust client builds: the crates the TUI binary links, production code only.
const CLIENT = 'packages/openlayer-client-rs/src'
const rust = loadRustSources(repo, [
	CLIENT,
	'apps/openlayer-tui/src',
	'apps/openlayer-tui/app/src',
	'packages/openlayer-render-rs/src',
])
const rustSource = (file: string) => {
	const source = rust.get(file)
	if (!source) throw new Error(`${file} is missing`)
	return source
}
// Route ids with params blanked, as the Rust paths write `{task}` where the proxy writes `:taskId`.
const blankParams = (id: string) => id.replace(/:[A-Za-z]+/g, ':')
const rustRoutes = pathLiterals(rustSource(`${CLIENT}/sync/mod.rs`), 'path', /\bimpl\s+Route\b/)
const rustStreams = pathLiterals(rustSource(`${CLIENT}/sessions/live.rs`), 'stream_path')
if (rustRoutes.length === 0 || rustStreams.length === 0)
	throw new Error('cannot read the paths of Route::path in sync/mod.rs or stream_path in sessions/live.rs')
const rustFollowed = new Set([...rustRoutes, ...rustStreams])
const rustFollows = (id: string) => rustFollowed.has(blankParams(id))

// `sessions.queuedMessages.sendNow` is generated as `sessions_queued_messages_send_now`.
const operationName = (id: string) =>
	id
		.split('.')
		.map((part) => part.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`))
		.join('_')
const apiCalls = clientCalls(rust, `${CLIENT}/api.rs`)

const parityDirs = readdirSync(path.join(repo, 'apps/openlayer-tui/scripts')).filter((d) => d.endsWith('-parity'))
const paritySources = parityDirs.map(
	(d) =>
		[
			d,
			sourceFiles(path.join(repo, 'apps/openlayer-tui/scripts', d))
				.map((f) => readFileSync(f, 'utf8'))
				.join('\n'),
		] as const,
)
const parityFor = (fn: string) =>
	paritySources.filter(([, text]) => new RegExp(`\\b${escape(fn)}\\b`).test(text)).map(([d]) => d)

// ---------- classification ----------

type Status = 'covered' | 'deferred' | 'web-only' | 'excluded'
// planned marks a covered row its slice has not built yet; remaining says what is missing.
// Once the row is built the flag must go, so the list of planned rows only shrinks.
type Entry = { status: Status; slice?: 'A' | 'B'; reason?: string; planned?: true; remaining?: string }
// rust names the implementing symbol as `<file.rs>:<name>`; a planned row names it when it exists.
type RuleEntry = Entry & { fn: string; file: string; what: string; rust?: string }
type Classification = {
	shapes: Record<string, Entry>
	procedures: Record<string, Entry>
	rules: Record<string, RuleEntry>
}
const classification: Classification = JSON.parse(readFileSync(classificationPath, 'utf8'))
const errors: string[] = []

function check(kind: string, id: string, e: Entry) {
	if (!['covered', 'deferred', 'web-only', 'excluded'].includes(e.status))
		errors.push(`${kind} ${id}: bad status ${e.status}`)
	if (e.status === 'covered' && e.slice !== 'A' && e.slice !== 'B')
		errors.push(`${kind} ${id}: covered needs slice A or B`)
	if (e.status !== 'covered' && e.slice) errors.push(`${kind} ${id}: only covered rows take a slice`)
	if (e.status !== 'covered' && !e.reason?.trim()) errors.push(`${kind} ${id}: ${e.status} needs a reason`)
	if (e.planned && e.status !== 'covered') errors.push(`${kind} ${id}: only covered rows can be planned`)
	if (Boolean(e.planned) !== Boolean(e.remaining?.trim()))
		errors.push(`${kind} ${id}: planned and remaining (what is missing) go together`)
}

// A covered row is built or planned, never both, never neither.
function ratchet(kind: string, id: string, e: Entry, built: boolean, missing: string) {
	if (e.status !== 'covered') return
	if (e.planned && built) errors.push(`${kind} ${id}: built now, drop its planned flag`)
	if (!e.planned && !built) errors.push(`${kind} ${id}: covered but ${missing}; build it or mark it planned`)
}

const baseRoutes = proxyRoutes(baseRef)
const headRoutes = proxyRoutes(headRef)
const baseIds = new Set(baseRoutes.map((r) => r.id))
const headIds = new Set(headRoutes.map((r) => r.id))
const allRoutes = [...baseRoutes, ...headRoutes.filter((r) => !baseIds.has(r.id))]
const daemonOnly = allRoutes.filter((r) => r.audience === 'daemon')
const clientRoutes = allRoutes.filter((r) => r.audience !== 'daemon')

const contractDrift = git('diff', '--stat', baseRef, '--', 'contracts/openlayer-api-contract/src').trim()
const contractModule = await import(path.join(repo, 'contracts/openlayer-api-contract/src/contract-router.ts'))
const uiProcedures = procedures(contractModule.OpenlayerApiContract)
const daemonProcedures = procedures(contractModule.OpenlayerDaemonApiContract)

for (const r of clientRoutes) {
	const e = classification.shapes[r.id]
	if (!e) errors.push(`shape ${r.id}: unclassified`)
	else check('shape', r.id, e)
}
for (const [id, e] of Object.entries(classification.shapes)) {
	const exists = clientRoutes.some((r) => r.id === id)
	if (!e.planned && !exists)
		errors.push(`shape ${id}: classified but no longer a client route at ${baseRef} or ${headRef}`)
	else
		ratchet(
			'shape',
			id,
			e,
			exists && rustFollows(id),
			exists ? 'neither Route::path nor stream_path follows it' : 'the proxy has no such route',
		)
}
for (const followed of rustFollowed) {
	const covered = Object.entries(classification.shapes).some(
		([id, e]) => e.status === 'covered' && blankParams(id) === followed,
	)
	if (!covered) errors.push(`shape ${followed}: the Rust client follows it, yet no covered shape matches`)
}
for (const p of uiProcedures) {
	const e = classification.procedures[p.id]
	if (!e) errors.push(`procedure ${p.id}: unclassified`)
	else check('procedure', p.id, e)
}
for (const id of Object.keys(classification.procedures))
	if (!uiProcedures.some((p) => p.id === id))
		errors.push(`procedure ${id}: classified but not in OpenlayerApiContract`)
for (const [id, rule] of Object.entries(classification.rules)) {
	check('rule', id, rule)
	const file = path.join(repo, rule.file)
	const text = existsSync(file) ? readFileSync(file, 'utf8') : undefined
	if (!text) errors.push(`rule ${id}: ${rule.file} does not exist`)
	else if (
		!new RegExp(
			`export\\s+(?:async\\s+)?(?:function\\*?|const|let|class|type|interface)\\s+${escape(rule.fn)}\\b|export\\s*\\{[^}]*\\b${escape(rule.fn)}\\b`,
		).test(text)
	)
		errors.push(`rule ${id}: ${rule.fn} is not exported from ${rule.file}`)
}
for (const op of rustOperations)
	if (classification.procedures[op]?.status === 'web-only')
		errors.push(`procedure ${op}: the prototype's Rust client calls it, yet it is classified web-only`)

// A call from a fn production code never reaches is not a call the client makes.
const called = new Set<string>()
for (const call of apiCalls) {
	const p = uiProcedures.find((u) => operationName(u.id) === call.operation)
	if (!p) errors.push(`api.rs ${call.caller}: calls ${call.operation}, which is no OpenlayerApiContract procedure`)
	else if (call.reachable) called.add(p.id)
}
for (const id of called)
	if (classification.procedures[id]?.status !== 'covered')
		errors.push(`procedure ${id}: api.rs calls it, yet it is not classified covered`)
for (const [id, e] of Object.entries(classification.procedures))
	ratchet('procedure', id, e, called.has(id), 'no reachable fn in api.rs calls it')

for (const [id, rule] of Object.entries(classification.rules)) {
	if (rule.rust && rule.status !== 'covered') errors.push(`rule ${id}: only covered rows name a rust symbol`)
	if (rule.status !== 'covered') continue
	const problem = rule.rust ? symbolProblem(rust, rule.rust) : 'it names no rust symbol'
	ratchet('rule', id, rule, problem === undefined, problem ?? '')
}

// ---------- markdown ----------

const cell = (s: string | undefined) => (s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const statusCell = (e: Entry | undefined) =>
	e ? (e.status === 'covered' ? `covered (${e.slice})${e.planned ? ', planned' : ''}` : e.status) : '**UNCLASSIFIED**'
const counts = (entries: (Entry | undefined)[]) => {
	const c: Record<string, number> = { covered: 0, deferred: 0, 'web-only': 0, excluded: 0 }
	for (const e of entries) if (e) c[e.status] = (c[e.status] ?? 0) + 1
	return c
}

const plannedShapes = Object.entries(classification.shapes).filter(
	([id, e]) => e.planned && !clientRoutes.some((r) => r.id === id),
)
const shapeEntries = [...clientRoutes.map((r) => classification.shapes[r.id]), ...plannedShapes.map(([, e]) => e)]
const procEntries = uiProcedures.map((p) => classification.procedures[p.id])
const ruleEntries = Object.values(classification.rules)
const lines: string[] = []
const out = (s = '') => lines.push(s)

out('# openlayer-tui client surface inventory')
out()
out(
	`Generated by \`bun inventory.ts\` from the repo: proxy routes at \`${baseRef}\` and \`${headRef}\`, the API contract from the working tree.`,
)
if (contractDrift)
	out(
		`\nWarning: contracts/openlayer-api-contract differs between ${baseRef} and the working tree:\n\n\`\`\`\n${contractDrift}\n\`\`\``,
	)
out()
out('| Kind | covered A | covered B | deferred | web-only | excluded | total |')
out('|---|---|---|---|---|---|---|')
for (const [kind, entries] of [
	['Electric shapes and streams', shapeEntries],
	['UI contract procedures', procEntries],
	['Web rules', ruleEntries],
] as const) {
	const c = counts(entries)
	const a = entries.filter((e) => e?.status === 'covered' && e.slice === 'A').length
	out(`| ${kind} | ${a} | ${c.covered - a} | ${c.deferred} | ${c['web-only']} | ${c.excluded} | ${entries.length} |`)
}
out()
out(
	'`excluded` means not a client surface the TUI must decide on: a legacy route no current client reads, or a procedure only another client kind calls. The reason says which.',
)

out()
out('## 1. Electric shapes and streams')
out()
out(
	`Client-readable routes mounted in \`${PROXY}/server.ts\`. "Base" means the route exists on \`${baseRef}\`; a route only on \`${headRef}\` is prototype-only. "Web reads" means an openlayer-ui collection or \`\${SYNC_ORIGIN}\` URL reads it (a blank can still be read through a constant or a computed path; the reason says so); "Rust" means \`Route::path\` (shapes) or \`stream_path\` (streams) in \`${CLIENT}\` follows it. A covered route must be followed unless it is planned.`,
)
out()
out('| Route | Kind | Table | Audience | Base | Web reads | Rust | Status | Reason |')
out('|---|---|---|---|---|---|---|---|---|')
for (const r of clientRoutes) {
	const e = classification.shapes[r.id]
	const base = baseIds.has(r.id) ? (headIds.has(r.id) ? 'yes' : 'removed on head') : 'prototype-only, not on main'
	out(
		`| \`${r.id}\` | ${r.kind}${r.columnSubset ? ' (column subset)' : ''} | ${r.table ?? ''} | ${r.audience} | ${base} | ${webReads(r.id) ? 'yes' : ''} | ${rustFollows(r.id) ? 'yes' : ''} | ${statusCell(e)} | ${cell(e?.reason)} |`,
	)
}
for (const [id, e] of plannedShapes)
	out(`| \`${id}\` | shape |  | user | planned, not built yet |  |  | ${statusCell(e)} | ${cell(e.reason)} |`)
out()
out(
	`Daemon-only routes (\`daemonCredentialsOnly\`), listed for completeness and not classified: ${daemonOnly.map((r) => `\`${r.id}\``).join(', ')}.`,
)

out()
out('## 2. UI contract procedures')
out()
out(
	'`OpenlayerApiContract` in `contracts/openlayer-api-contract/src/contract-router.ts` (UI to API). The daemon contract, `OpenlayerDaemonApiContract` in the same file, is a separate export served behind daemon authorization and is not listed here.',
)
out(
	`It has ${daemonProcedures.length} procedures. "Web files" counts openlayer-ui and packages/ui files that name the dotted path; "Rust" is \`called\` when a fn in \`${CLIENT}/api.rs\` that production code reaches calls its generated operation, and \`generated\` when it is only in \`codegen/generate-openapi.ts\` OPERATIONS (so \`check:contract-drift\` guards its types). A covered procedure must be called unless it is planned.`,
)
out()
out('| Procedure | HTTP | Web files | Rust | Status | Reason |')
out('|---|---|---|---|---|---|')
for (const p of uiProcedures) {
	const e = classification.procedures[p.id]
	const webFiles = uiFilesMatching(new RegExp(`\\.${escape(p.id)}\\b`))
	out(
		`| \`${p.id}\` | ${p.method} ${p.path} | ${webFiles} | ${called.has(p.id) ? 'called' : rustOperations.has(p.id) ? 'generated' : ''} | ${statusCell(e)} | ${cell(e?.reason)} |`,
	)
}

out()
out('## 3. Web rules')
out()
out(
	'Hand-listed; the script checks each function is still exported from its file. "Parity" lists the `apps/openlayer-tui/scripts/*-parity` dumpers that call the function, so a committed golden holds the TUI to it. "Rust" is the implementing symbol: a covered rule that is not planned must name one that is defined once in the Rust crates and reached from production code (`rust-sources.ts` says how, and what it cannot see).',
)
out()
out('| Rule | Function | File | What it enforces | Parity | Rust | Status | Reason |')
out('|---|---|---|---|---|---|---|---|')
for (const [id, rule] of Object.entries(classification.rules)) {
	out(
		`| ${id} | \`${rule.fn}\` | \`${rule.file}\` | ${cell(rule.what)} | ${parityFor(rule.fn).join(', ')} | ${rule.rust ? `\`${rule.rust.replace(/^.*\/src\//, '')}\`` : ''} | ${statusCell(rule)} | ${cell(rule.reason)} |`,
	)
}

const planned = (slice: string) =>
	[
		...Object.entries(classification.shapes).map(([id, e]) => ['shape', id, e] as const),
		...Object.entries(classification.procedures).map(([id, e]) => ['procedure', id, e] as const),
		...Object.entries(classification.rules).map(([id, e]) => ['rule', id, e] as const),
	].filter(([, , e]) => e.status === 'covered' && e.slice === slice && e.planned)

out()
out('## 4. Not built yet')
out()
out(
	'Covered rows marked `planned`: the slice promises them, the Rust client does not have them yet. The check fails when a planned row gets built and keeps its flag, so these lists only shrink. Gate 3 runs `bun apps/openlayer-tui/scripts/surface-inventory/inventory.ts --gate A`, which fails while slice A lists anything.',
)
for (const slice of ['A', 'B']) {
	const rows = planned(slice)
	out()
	out(`### Slice ${slice}: ${rows.length} planned`)
	if (rows.length === 0) continue
	out()
	out('| Kind | Row | What remains |')
	out('|---|---|---|')
	for (const [kind, id, e] of rows) out(`| ${kind} | \`${id}\` | ${cell(e.remaining)} |`)
}

if (gateSlice) {
	const rows = planned(gateSlice)
	console.log(`slice ${gateSlice}: ${rows.length} planned row(s)`)
	for (const [kind, id, e] of rows) console.log(`  ${kind} ${id}: ${e.remaining}`)
	if (rows.length > 0) errors.push(`gate: slice ${gateSlice} still has ${rows.length} planned row(s)`)
} else console.log(lines.join('\n'))
if (errors.length > 0) {
	console.error(`inventory: ${errors.length} problem(s)`)
	for (const e of errors) console.error(`  ${e}`)
	process.exit(1)
}
