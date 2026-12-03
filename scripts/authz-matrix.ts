#!/usr/bin/env bun
/**
 * Static authorization matrix for openlayer-api and the Electric proxy.
 *
 * Usage: bun scripts/authz-matrix.ts [--check] [--report <dir>]
 *   (no flag)       rewrites apps/openlayer-api/test/authz/authorization-gates.expected.csv
 *   --check         exits 1 when that file differs from what the router implies
 *   --report <dir>  also writes the full authz-matrix.csv and authz-matrix-summary.md there
 *
 * The expectations file holds only the gate columns (plane, procedure, http, auth_level,
 * pat_accepted), so edits that keep every gate leave it unchanged. The HTTP gate suite in
 * apps/openlayer-api/test/authz checks every row against the running app.
 *
 * Exits 1 when a router leaf cannot be resolved to a base, or when the router and the contract
 * disagree, so a rewrite that breaks the derivation fails loudly instead of silently dropping rows.
 *
 * The auth level of a procedure is derived from code, not from base names: each middleware in
 * the base chain (and any procedure-level .use()) is classified by what its source does
 * (rejects null auth, calls isOrganizationAdmin, isLaunchToken,
 * sharesMetricsWithMembers). Renaming a base keeps the matrix stable; changing what it checks
 * changes the matrix.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const repo = resolve(import.meta.dir, '..')
const checkOnly = process.argv.includes('--check')
const reportFlag = process.argv.indexOf('--report')
const reportDir = reportFlag === -1 ? null : resolve(process.argv[reportFlag + 1] ?? '.')
const expectedFile = join(repo, 'apps/openlayer-api/test/authz/authorization-gates.expected.csv')
const apiSrc = join(repo, 'apps/openlayer-api/src')
const proxySrc = join(repo, 'apps/openlayer-electric-proxy/src')

// typescript is not a root dependency; take the newest 5.x the isolated store has (7.x is the Go port, no JS API).
function loadTypescript() {
	const store = join(repo, 'node_modules/.bun')
	const candidates = readdirSync(store)
		.filter((d) => /^typescript@5\.\d+\.\d+$/.test(d))
		.sort((a, b) => Bun.semver.order(a.split('@')[1]!, b.split('@')[1]!))
	const pick = candidates.at(-1)
	if (!pick) throw new Error(`no typescript@5.x under ${store}`)
	return require(join(store, pick, 'node_modules/typescript')) as typeof import('typescript')
}
const ts = loadTypescript()
type Node = import('typescript').Node
type Expression = import('typescript').Expression
type SourceFile = import('typescript').SourceFile

const rel = (p: string) => relative(repo, p)

// ---------- source helpers ----------

const sourceCache = new Map<string, SourceFile>()
function parse(file: string): SourceFile {
	let sf = sourceCache.get(file)
	if (!sf) {
		sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
		sourceCache.set(file, sf)
	}
	return sf
}

function resolveModule(fromFile: string, spec: string): string | null {
	if (!spec.startsWith('.')) return null
	const base = resolve(dirname(fromFile), spec)
	for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base]) {
		if (existsSync(candidate) && candidate.match(/\.tsx?$/)) return candidate
	}
	return null
}

type ImportBinding = { file: string | null; spec: string; name: string }
function importsOf(sf: SourceFile): Map<string, ImportBinding> {
	const map = new Map<string, ImportBinding>()
	for (const stmt of sf.statements) {
		if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
		const spec = stmt.moduleSpecifier.text
		const file = resolveModule(sf.fileName, spec)
		const named = stmt.importClause?.namedBindings
		if (named && ts.isNamedImports(named)) {
			for (const el of named.elements) {
				map.set(el.name.text, { file, spec, name: (el.propertyName ?? el.name).text })
			}
		}
	}
	return map
}

type Decl = { file: string; name: string; init: Expression; node: Node }

/** Find an exported/top-level const by name, following `export { x } from './y'`. */
function findConst(file: string, name: string, seen = new Set<string>()): Decl | null {
	const key = `${file}#${name}`
	if (seen.has(key)) return null
	seen.add(key)
	const sf = parse(file)
	for (const stmt of sf.statements) {
		if (ts.isVariableStatement(stmt)) {
			for (const d of stmt.declarationList.declarations) {
				if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) {
					return { file, name, init: d.initializer, node: d }
				}
			}
		}
		if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
			for (const el of stmt.exportClause.elements) {
				if (el.name.text !== name) continue
				const local = (el.propertyName ?? el.name).text
				if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
					const target = resolveModule(file, stmt.moduleSpecifier.text)
					if (target) return findConst(target, local, seen)
				} else {
					return findConst(file, local, seen)
				}
			}
		}
	}
	const imp = importsOf(sf).get(name)
	if (imp?.file) return findConst(imp.file, imp.name, seen)
	return null
}

type Step = { kind: 'segment'; name: string } | { kind: 'call'; name: string; args: readonly Expression[] }
/** Unwind `root.a.b.use(x).c.handler(fn)` into root + ordered steps. */
function unwind(expr: Expression): { root: string | null; rootNode: Expression; steps: Step[] } {
	const raw: Array<{ prop?: string; args?: readonly Expression[] }> = []
	let cur: Expression = expr
	for (;;) {
		if (
			ts.isParenthesizedExpression(cur) ||
			ts.isAsExpression(cur) ||
			ts.isNonNullExpression(cur) ||
			ts.isSatisfiesExpression(cur)
		) {
			cur = cur.expression
		} else if (ts.isCallExpression(cur)) {
			raw.push({ args: cur.arguments })
			cur = cur.expression
		} else if (ts.isPropertyAccessExpression(cur)) {
			raw.push({ prop: cur.name.text })
			cur = cur.expression
		} else break
	}
	raw.reverse()
	const steps: Step[] = []
	for (let i = 0; i < raw.length; i++) {
		const r = raw[i]!
		if (r.prop !== undefined) {
			const next = raw[i + 1]
			if (next && next.args) {
				steps.push({ kind: 'call', name: r.prop, args: next.args })
				i++
			} else steps.push({ kind: 'segment', name: r.prop })
		} else if (r.args) {
			steps.push({ kind: 'call', name: '(call)', args: r.args })
		}
	}
	return { root: ts.isIdentifier(cur) ? cur.text : null, rootNode: cur, steps }
}

// ---------- middleware classification ----------

type Flags = { auth: boolean; admin: boolean; launch: boolean; metricsAudience: boolean }
const noFlags = (): Flags => ({ auth: false, admin: false, launch: false, metricsAudience: false })
const orFlags = (a: Flags, b: Flags): Flags => ({
	auth: a.auth || b.auth,
	admin: a.admin || b.admin,
	launch: a.launch || b.launch,
	metricsAudience: a.metricsAudience || b.metricsAudience,
})

/** Expand identifiers in a middleware expression to their initializer text (one file hop each). */
function middlewareText(file: string, expr: Expression, depth = 0): { text: string; name: string } {
	if (ts.isIdentifier(expr)) {
		const decl = findConst(file, expr.text)
		if (decl && depth < 3) {
			const inner = middlewareText(decl.file, decl.init, depth + 1)
			return { text: inner.text, name: expr.text }
		}
		return { text: '', name: expr.text }
	}
	let text = expr.getText()
	// expand identifiers that point at same-file middlewares (e.g. requireAuth inside a chain)
	const sf = parse(file)
	for (const m of text.matchAll(/\b([a-zA-Z_]\w*)\b/g)) {
		const id = m[1]!
		if (/^(context|next|errors|auth|path|input|error|async|await|return|throw|if|try|catch|const)$/.test(id))
			continue
		const decl = findConst(file, id)
		if (decl && decl.file === sf.fileName && depth < 3 && /middleware\(/.test(decl.init.getText())) {
			text += `\n${middlewareText(decl.file, decl.init, depth + 1).text}`
		}
	}
	return { text, name: ts.isArrowFunction(expr) || ts.isFunctionExpression(expr) ? '(inline)' : text.slice(0, 40) }
}

function classify(text: string): Flags {
	return {
		auth: /if\s*\(\s*!\s*(context\.)?auth\s*\)\s*throw\s+errors\.UNAUTHORIZED/.test(text),
		admin:
			/isOrganizationAdmin\(\s*(context\.)?auth|role\s*===\s*'admin'/.test(text) &&
			!/sharesMetricsWithMembers\(/.test(text),
		launch: /isLaunchToken\(/.test(text),
		metricsAudience: /sharesMetricsWithMembers\(/.test(text),
	}
}

// ---------- bases ----------

type BaseInfo = { name: string; plane: 'api' | 'daemon' | 'unknown'; flags: Flags; chain: string[] }
const baseCache = new Map<string, BaseInfo | null>()

/** Resolve a builder identifier (a base or an implementer) to plane + accumulated flags. */
function analyzeBuilder(file: string, name: string, depth = 0): BaseInfo | null {
	const key = `${file}#${name}`
	if (baseCache.has(key)) return baseCache.get(key)!
	const decl = findConst(file, name)
	if (!decl || depth > 6) {
		baseCache.set(key, null)
		return null
	}
	const initText = decl.init.getText()
	const implMatch = initText.match(/^implement(?:Effect)?\(\s*(\w+)/)
	if (implMatch) {
		const plane = /Daemon/.test(implMatch[1]!) ? 'daemon' : 'api'
		const info: BaseInfo = { name, plane, flags: noFlags(), chain: [] }
		baseCache.set(key, info)
		return info
	}
	const { root, steps } = unwind(decl.init)
	if (!root) {
		baseCache.set(key, null)
		return null
	}
	const parent = analyzeBuilder(decl.file, root, depth + 1)
	if (!parent) {
		baseCache.set(key, null)
		return null
	}
	let flags = parent.flags
	const chain = [...parent.chain]
	for (const s of steps) {
		if (s.kind === 'call' && s.name === 'use' && s.args[0]) {
			const mw = middlewareText(decl.file, s.args[0])
			const f = classify(mw.text)
			flags = orFlags(flags, f)
			chain.push(describeFlags(f) || 'passthrough')
		}
	}
	const info: BaseInfo = { name, plane: parent.plane, flags, chain }
	baseCache.set(key, info)
	return info
}

function describeFlags(f: Flags): string {
	return [f.auth && 'auth', f.admin && 'admin', f.launch && 'launch', f.metricsAudience && 'metrics-audience']
		.filter(Boolean)
		.join('+')
}

function authLevel(plane: string, f: Flags): string {
	if (f.launch) return 'launch token'
	if (plane === 'daemon') return f.auth ? 'daemon token' : 'daemon (no auth check!)'
	if (f.admin) return 'admin'
	if (f.metricsAudience) return 'member + metrics audience'
	if (f.auth) return 'member'
	return 'public'
}

function credentialFor(level: string): string {
	if (level === 'launch token') return 'launchToken in input body (ledger launch token)'
	if (level.startsWith('daemon')) return 'x-daemon-authorization ledger daemon credential'
	if (level === 'public') return 'none (Authorization parsed if present)'
	return 'Authorization: Bearer ledger session or PAT, or the session cookie'
}

/** PAT contexts are built with role=member, so admin-gated routes reject them. */
function patAccepted(level: string): string {
	if (level === 'admin') return 'no (PAT role=member)'
	if (level === 'public') return 'optional'
	if (level === 'launch token' || level.startsWith('daemon')) return 'no'
	return 'yes'
}

// ---------- handler scanning ----------

/** Text of a declaration plus the same-file top-level functions/consts it references, transitively. */
function closureText(decl: Decl): string {
	const sf = parse(decl.file)
	const locals = new Map<string, string>()
	for (const stmt of sf.statements) {
		if (ts.isFunctionDeclaration(stmt) && stmt.name) locals.set(stmt.name.text, stmt.getText())
		if (ts.isVariableStatement(stmt)) {
			for (const d of stmt.declarationList.declarations) {
				if (ts.isIdentifier(d.name) && d.initializer && d.name.text !== decl.name)
					locals.set(d.name.text, d.getText())
			}
		}
	}
	const seen = new Set<string>()
	const parts = [decl.node.getText()]
	for (let i = 0; i < parts.length; i++) {
		for (const m of parts[i]!.matchAll(/\b([a-zA-Z_]\w*)\b/g)) {
			const id = m[1]!
			if (seen.has(id) || !locals.has(id)) continue
			seen.add(id)
			parts.push(locals.get(id)!)
		}
	}
	return parts.join('\n')
}

const ROLE_CHECKS: Array<[string, RegExp]> = [
	['isOrganizationAdmin()', /isOrganizationAdmin\(/],
	['reads auth.role/roles claim', /\bauth\??\.roles?\b/],
	['metrics audience', /isInMetricsAudience\(|sharesMetricsWithMembers\(/],
	['throws FORBIDDEN', /errors\.FORBIDDEN\(/],
	['throws UNAUTHORIZED', /errors\.UNAUTHORIZED\(/],
]

function roleChecks(text: string): string[] {
	return ROLE_CHECKS.filter(([, re]) => re.test(text)).map(([label]) => label)
}

// ---------- contract ----------

type ContractLeaf = { path: string; method: string; httpPath: string | null }
async function contractLeaves(): Promise<{ api: Map<string, ContractLeaf>; daemon: Map<string, ContractLeaf> }> {
	const mod = await import(join(repo, 'contracts/openlayer-api-contract/src/contract-router.ts'))
	const walk = (node: unknown, prefix: string[], out: Map<string, ContractLeaf>) => {
		if (!node || typeof node !== 'object') return
		const orpc = (node as Record<string, unknown>)['~orpc'] as
			| { route?: { method?: string; path?: string } }
			| undefined
		if (orpc && 'errorMap' in orpc) {
			const p = prefix.join('.')
			out.set(p, { path: p, method: orpc.route?.method ?? 'POST', httpPath: orpc.route?.path ?? null })
			return
		}
		for (const [k, v] of Object.entries(node)) walk(v, [...prefix, k], out)
	}
	const api = new Map<string, ContractLeaf>()
	const daemon = new Map<string, ContractLeaf>()
	walk(mod.OpenlayerApiContract, [], api)
	walk(mod.OpenlayerDaemonApiContract, [], daemon)
	return { api, daemon }
}

// ---------- router ----------

type Row = {
	plane: string
	procedure: string
	http: string
	base: string
	auth_level: string
	credential: string
	pat_accepted: string
	middleware_chain: string
	procedure_use: string
	handler_checks: string
	reads_optional_auth: string
	file: string
}

const problems: string[] = []

function routerLeaves(
	routerFile: string,
	exportName: string,
): { routerBase: string | null; leaves: Array<{ path: string; ident: string }> } {
	const decl = findConst(routerFile, exportName)
	if (!decl) throw new Error(`router ${exportName} not found in ${rel(routerFile)}`)
	const { root, steps } = unwind(decl.init)
	const routerCall = steps.find((s) => s.kind === 'call' && s.name === 'router')
	if (
		!routerCall ||
		routerCall.kind !== 'call' ||
		!routerCall.args[0] ||
		!ts.isObjectLiteralExpression(routerCall.args[0])
	) {
		throw new Error(`${exportName}: expected <builder>.router({...})`)
	}
	const leaves: Array<{ path: string; ident: string }> = []
	const walk = (obj: import('typescript').ObjectLiteralExpression, prefix: string[]) => {
		for (const p of obj.properties) {
			if (ts.isPropertyAssignment(p)) {
				const key = p.name.getText().replace(/['"]/g, '')
				if (ts.isObjectLiteralExpression(p.initializer)) walk(p.initializer, [...prefix, key])
				else if (ts.isIdentifier(p.initializer))
					leaves.push({ path: [...prefix, key].join('.'), ident: p.initializer.text })
				else
					problems.push(
						`${exportName}.${[...prefix, key].join('.')}: unsupported router value ${p.initializer.getText().slice(0, 60)}`,
					)
			} else if (ts.isShorthandPropertyAssignment(p)) {
				leaves.push({ path: [...prefix, p.name.text].join('.'), ident: p.name.text })
			} else problems.push(`${exportName}: unsupported router member ${p.getText().slice(0, 60)}`)
		}
	}
	walk(routerCall.args[0], [])
	return { routerBase: root, leaves }
}

function analyzeProcedures(
	plane: 'api' | 'daemon',
	exportName: string,
	contract: Map<string, ContractLeaf>,
	rpcPrefix: string,
): Row[] {
	const routerFile = join(apiSrc, 'orpc/router.ts')
	const { routerBase, leaves } = routerLeaves(routerFile, exportName)
	const routerBaseInfo = routerBase ? analyzeBuilder(routerFile, routerBase) : null
	const rows: Row[] = []
	for (const leaf of leaves) {
		const decl = findConst(routerFile, leaf.ident)
		if (!decl) {
			problems.push(`${plane}.${leaf.path}: cannot find declaration of ${leaf.ident}`)
			continue
		}
		const { root, steps } = unwind(decl.init)
		const base = root ? analyzeBuilder(decl.file, root) : null
		if (!base) {
			problems.push(`${plane}.${leaf.path}: ${leaf.ident} is not built from a recognised base (root=${root})`)
			continue
		}
		if (base.plane !== plane)
			problems.push(`${plane}.${leaf.path}: base ${base.name} belongs to plane ${base.plane}`)
		const segments = steps.filter((s) => s.kind === 'segment').map((s) => s.name)
		const contractPath = segments.join('.')
		if (contractPath !== leaf.path)
			problems.push(`${plane}.${leaf.path}: implementation targets contract path ${contractPath}`)
		let flags = orFlags(base.flags, routerBaseInfo?.flags ?? noFlags())
		const uses: string[] = []
		for (const s of steps) {
			if (s.kind === 'call' && s.name === 'use' && s.args[0]) {
				const mw = middlewareText(decl.file, s.args[0])
				const f = classify(mw.text)
				flags = orFlags(flags, f)
				uses.push(`${mw.name}${describeFlags(f) ? `[${describeFlags(f)}]` : ''}`)
			}
		}
		const level = authLevel(plane, flags)
		const text = closureText(decl)
		const c = contract.get(leaf.path)
		if (!c) problems.push(`${plane}.${leaf.path}: not in contract`)
		const httpPath = c?.httpPath ?? `/${leaf.path.replaceAll('.', '/')}`
		rows.push({
			plane,
			procedure: leaf.path,
			http: `${c?.method ?? 'POST'} ${rpcPrefix}${httpPath}`,
			base: base.name,
			auth_level: level,
			credential: credentialFor(level),
			pat_accepted: plane === 'api' ? patAccepted(level) : 'no',
			middleware_chain: [
				...(routerBaseInfo && routerBaseInfo.chain.length ? [`router:${routerBase}`] : []),
				...base.chain,
			].join(' > '),
			procedure_use: uses.join(' > '),
			handler_checks: roleChecks(text).join('; '),
			reads_optional_auth: level === 'public' && /context\.auth\b/.test(text) ? 'yes' : '',
			file: `${rel(decl.file)}:${parse(decl.file).getLineAndCharacterOfPosition(decl.node.getStart()).line + 1}`,
		})
	}
	for (const p of contract.keys()) {
		if (!leaves.some((l) => l.path === p)) problems.push(`${plane}.${p}: in contract but not in router`)
	}
	return rows
}

// ---------- plain Hono routes ----------

function honoRoutes(): Row[] {
	const rows: Row[] = []
	const scan = (
		file: string,
		plane: string,
		classifier: (path: string, fileText: string, offset: number, authAt: number) => string,
	) => {
		const text = readFileSync(file, 'utf8')
		const authAt = text.search(/\.use\([^)]*createAuthMiddleware\(/)
		for (const m of text.matchAll(/\bapp\.(get|post|put|patch|delete|all)\(\s*(['"`])([^'"`]+)\2/g)) {
			const level = classifier(m[3]!, text, m.index!, authAt)
			const line = text.slice(0, m.index).split('\n').length
			rows.push({
				plane,
				procedure: m[3]!,
				http: `${m[1]!.toUpperCase()} ${m[3]}`,
				base: '(hono)',
				auth_level: level,
				credential:
					level === 'user session or daemon credential'
						? 'Authorization: Bearer ledger session (no PAT) or x-daemon-authorization'
						: level === 'webhook signature'
							? 'provider signature header'
							: level === 'oauth state'
								? 'state query param'
								: 'none',
				pat_accepted: 'no',
				middleware_chain: '',
				procedure_use: '',
				handler_checks: '',
				reads_optional_auth: '',
				file: `${rel(file)}:${line}`,
			})
		}
	}
	const apiClassifier = (path: string, fileText: string) => {
		if (path.startsWith('/webhooks/'))
			return /verify|constructEvent|signature/i.test(fileText) ? 'webhook signature' : 'public (unsigned webhook)'
		if (/callback/.test(path)) return /state/.test(fileText) ? 'oauth state' : 'public'
		return 'public'
	}
	scan(join(apiSrc, 'app.ts'), 'api-hono', apiClassifier)
	for (const f of readdirSync(join(apiSrc, 'webhooks')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
		scan(join(apiSrc, 'webhooks', f), 'api-hono', apiClassifier)
	}
	// shortcut: proxy routes are classified by file order relative to the file's createAuthMiddleware .use(); prefixes from server.ts app.route() are not joined.
	const proxyClassifier = (_path: string, _t: string, offset: number, authAt: number) =>
		authAt >= 0 && offset > authAt ? 'user session or daemon credential' : 'public'
	scan(join(proxySrc, 'server.ts'), 'electric-proxy', proxyClassifier)
	for (const f of readdirSync(join(proxySrc, 'routes')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
		scan(join(proxySrc, 'routes', f), 'electric-proxy', proxyClassifier)
	}
	return rows
}

// ---------- main ----------

const contract = await contractLeaves()
const rows = [
	...analyzeProcedures('api', 'apiRouter', contract.api, '/rpc/api/v1'),
	...analyzeProcedures('daemon', 'daemonRouter', contract.daemon, '/rpc/daemon/v1'),
	...honoRoutes(),
]

// Anchors guard the classifier itself: if a rule stops matching, these known procedures change level.
const ANCHORS: Array<[string, string]> = [
	['api.auth.admin.users.list', 'admin'],
	['api.auth.user.settings.get', 'member'],
	['api.public.artifacts.info', 'public'],
	['api.auth.daemon.token.exchange', 'launch token'],
	['api.tasks.create', 'member'],
	['daemon.comments.get', 'daemon token'],
]
for (const [id, expected] of ANCHORS) {
	const row = rows.find((r) => `${r.plane}.${r.procedure}` === id)
	if (row && row.auth_level !== expected) problems.push(`anchor ${id}: expected ${expected}, got ${row.auth_level}`)
}

const columns = Object.keys(rows[0]!) as Array<keyof Row>
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v)
const csv = [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n'

const countBy = (items: Row[], key: (r: Row) => string) => {
	const m = new Map<string, number>()
	for (const r of items) m.set(key(r), (m.get(key(r)) ?? 0) + 1)
	return [...m.entries()].sort((a, b) => b[1] - a[1])
}
const table = (title: string, entries: Array<[string, number]>) =>
	[`### ${title}`, '', '| value | count |', '|---|---|', ...entries.map(([k, v]) => `| ${k} | ${v} |`), ''].join('\n')

const procRows = rows.filter((r) => r.plane === 'api' || r.plane === 'daemon')
const summary = [
	`# Authorization matrix summary`,
	'',
	`Generated by authz-matrix.ts from ${repo} at ${new Date().toISOString()}.`,
	`oRPC procedures: ${procRows.length} (api ${rows.filter((r) => r.plane === 'api').length}, daemon ${rows.filter((r) => r.plane === 'daemon').length}). Hono routes: ${rows.length - procRows.length}.`,
	'',
	table(
		'Auth level per plane',
		countBy(rows, (r) => `${r.plane} / ${r.auth_level}`),
	),
	table(
		'Base used',
		countBy(procRows, (r) => `${r.plane} / ${r.base}`),
	),
	table(
		'Procedures with in-handler checks',
		countBy(
			procRows.filter((r) => r.handler_checks),
			(r) => `${r.auth_level} / ${r.handler_checks}`,
		),
	),
	table(
		'PAT accepted (api plane)',
		countBy(
			rows.filter((r) => r.plane === 'api'),
			(r) => r.pat_accepted,
		),
	),
	`### Public procedures that read context.auth when present`,
	'',
	...procRows.filter((r) => r.reads_optional_auth).map((r) => `- ${r.plane}.${r.procedure}`),
	'',
	`### Problems (${problems.length})`,
	'',
	...(problems.length ? problems.map((p) => `- ${p}`) : ['- none']),
	'',
].join('\n')

if (problems.length) {
	console.error(summary)
	process.exit(1)
}
if (reportDir) {
	mkdirSync(reportDir, { recursive: true })
	writeFileSync(join(reportDir, 'authz-matrix.csv'), csv)
	writeFileSync(join(reportDir, 'authz-matrix-summary.md'), summary)
}

const GATE_COLUMNS = ['plane', 'procedure', 'http', 'auth_level', 'pat_accepted'] as const satisfies ReadonlyArray<
	keyof Row
>
const expected =
	[GATE_COLUMNS.join(','), ...procRows.map((r) => GATE_COLUMNS.map((c) => csvCell(r[c])).join(','))].join('\n') + '\n'
if (checkOnly) {
	const committed = existsSync(expectedFile) ? readFileSync(expectedFile, 'utf8') : ''
	if (committed !== expected) {
		console.error(`${rel(expectedFile)} is out of date. Run: bun scripts/authz-matrix.ts`)
		process.exit(1)
	}
	console.log(`${rel(expectedFile)}: ${procRows.length} procedures, up to date`)
} else {
	mkdirSync(dirname(expectedFile), { recursive: true })
	writeFileSync(expectedFile, expected)
	console.log(`wrote ${rel(expectedFile)}: ${procRows.length} procedures`)
}
