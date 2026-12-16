// Reads the TUI's Rust crates the way the inventory needs: production code only, with test items
// removed, so "the Rust client implements X" means shipped code reaches X.
//
// Limits, by design of a lexical scan rather than a compiler query:
// - A test item is one under `#[cfg(test)]` or a test-only feature (a `mod x;` file, honoring
//   `#[path]`, or an inline item), or a file under a `tests/` directory. `cfg(any(test, ...))`,
//   `cfg_attr` and other cfg forms are not recognized.
// - Reachability is by name, from a binary's `main`, every method of a trait impl, and item-level
//   code (consts, statics, impl headers). A reference is a whole-word use outside `use`
//   declarations, comments and string literals. Two items sharing a name are reached together, so
//   a rule symbol must be defined exactly once across the scanned crates.
// - Over-approximations: any trait impl counts as called, and a method reached by name reaches
//   every method of that name. Misses: names built by macros, and fns named only inside string
//   attributes such as serde's `deserialize_with`.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export type RustFile = {
	file: string
	// Comments and string contents blanked; offsets match the source.
	code: string
	// Comments blanked, strings kept; offsets match the source.
	literal: string
}

const blank = (s: string) => s.replace(/[^\n]/g, ' ')

// Blanks comments in both views and string or char contents in `code`, keeping every offset.
export function lex(text: string): { code: string; literal: string } {
	let code = ''
	let literal = ''
	let i = 0
	const emit = (raw: string, inCode: string, inLiteral: string) => {
		code += inCode
		literal += inLiteral
		i += raw.length
	}
	while (i < text.length) {
		const rest = text.slice(i, i + 3)
		if (rest.startsWith('//')) {
			const end = text.indexOf('\n', i)
			const raw = text.slice(i, end < 0 ? text.length : end)
			emit(raw, blank(raw), blank(raw))
			continue
		}
		if (rest.startsWith('/*')) {
			let depth = 0
			let j = i
			do {
				if (text.startsWith('/*', j)) {
					depth++
					j += 2
				} else if (text.startsWith('*/', j)) {
					depth--
					j += 2
				} else j++
			} while (depth > 0 && j < text.length)
			const raw = text.slice(i, j)
			emit(raw, blank(raw), blank(raw))
			continue
		}
		const rawString = /^(?:b|c)?r(#*)"/.exec(text.slice(i, i + 40))
		if (rawString && !/\w/.test(text[i - 1] ?? '')) {
			const close = `"${rawString[1]}`
			const end = text.indexOf(close, i + rawString[0].length)
			const raw = text.slice(i, end < 0 ? text.length : end + close.length)
			emit(raw, `${rawString[0]}${blank(raw.slice(rawString[0].length, raw.length - close.length))}${close}`, raw)
			continue
		}
		if (text[i] === '"') {
			let j = i + 1
			while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
			const raw = text.slice(i, j + 1)
			emit(raw, `"${blank(raw.slice(1, -1))}"`, raw)
			continue
		}
		if (text[i] === "'") {
			// A char literal closes within one char or one escape; anything else is a lifetime or label.
			const m = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^\\'\n][\uDC00-\uDFFF]?)'/.exec(
				text.slice(i, i + 12),
			)
			if (m) {
				emit(m[0], `'${' '.repeat(m[0].length - 2)}'`, m[0])
				continue
			}
		}
		emit(text[i], text[i], text[i])
	}
	return { code, literal }
}

// End offset (exclusive) of the item starting at `from`: its `;` or its closing brace at depth 0.
function itemEnd(code: string, from: number): number {
	let depth = 0
	for (let j = from; j < code.length; j++) {
		const c = code[j]
		if (c === '(' || c === '[' || c === '{') depth++
		else if (c === ')' || c === ']' || c === '}') {
			depth--
			if (depth === 0 && c === '}') return j + 1
		} else if (c === ';' && depth === 0) return j + 1
	}
	return code.length
}

// The crate's own tests, and the features only tests and the parity goldens turn on (Cargo.toml).
const TEST_ONLY = /#\[cfg\((?:test|feature\s*=\s*"(?:parity|fixtures)")\)\]/

// Removes test-only items; returns the files their `mod x;` declarations load.
export function withoutTestItems(file: string, source: string): { rust: RustFile; testFiles: string[] } {
	let { code, literal } = lex(source)
	const testFiles: string[] = []
	const cfgTest = new RegExp(TEST_ONLY.source, 'g')
	for (let m = cfgTest.exec(literal); m; m = cfgTest.exec(literal)) {
		let start = m.index + m[0].length
		let pathAttr: string | undefined
		for (
			let attr = /^\s*#\[[^\]]*\]/.exec(code.slice(start));
			attr;
			attr = /^\s*#\[[^\]]*\]/.exec(code.slice(start))
		) {
			pathAttr ??= /#\[path\s*=\s*"([^"]+)"\]/.exec(literal.slice(start, start + attr[0].length))?.[1]
			start += attr[0].length
		}
		const end = itemEnd(code, start)
		const outOfLine = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;$/.exec(code.slice(start, end))
		if (outOfLine) testFiles.push(...moduleFiles(file, outOfLine[1], pathAttr))
		code = code.slice(0, m.index) + blank(code.slice(m.index, end)) + code.slice(end)
		literal = literal.slice(0, m.index) + blank(literal.slice(m.index, end)) + literal.slice(end)
	}
	return { rust: { file, code, literal }, testFiles }
}

function moduleFiles(parent: string, name: string, pathAttr: string | undefined): string[] {
	if (pathAttr) return [path.join(path.dirname(parent), pathAttr)]
	const base = path.basename(parent)
	const dir = ['mod.rs', 'lib.rs', 'main.rs'].includes(base) ? path.dirname(parent) : parent.slice(0, -'.rs'.length)
	return [path.join(dir, `${name}.rs`), path.join(dir, name, 'mod.rs')]
}

function rustFiles(dir: string): string[] {
	if (!existsSync(dir)) return []
	return readdirSync(dir).flatMap((entry) => {
		const full = path.join(dir, entry)
		if (statSync(full).isDirectory()) return entry === 'tests' || entry === 'target' ? [] : rustFiles(full)
		return entry.endsWith('.rs') ? [full] : []
	})
}

// Production sources of the crates under `roots`, keyed by repo-relative path.
export function loadRustSources(repo: string, roots: string[]): Map<string, RustFile> {
	const files = roots.flatMap((root) => rustFiles(path.join(repo, root))).map((f) => path.relative(repo, f))
	const parsed = files.map((file) => withoutTestItems(file, readFileSync(path.join(repo, file), 'utf8')))
	const tests = new Set(parsed.flatMap((p) => p.testFiles))
	return new Map(parsed.filter((p) => !tests.has(p.rust.file)).map((p) => [p.rust.file, p.rust]))
}

// Body range of the first `fn <name>` after `after` (a regex over `code`), or undefined.
function fnBody(rust: RustFile, name: string, after?: RegExp): [number, number] | undefined {
	const from = after ? (after.exec(rust.code)?.index ?? -1) : 0
	if (from < 0) return undefined
	const re = new RegExp(`\\bfn\\s+${name}\\b`, 'g')
	re.lastIndex = from
	const m = re.exec(rust.code)
	if (!m) return undefined
	const open = rust.code.indexOf('{', m.index)
	return [open, itemEnd(rust.code, open)]
}

// String literals in a fn's body, with `{param}` slots written as `:` (the inventory's blank).
export function pathLiterals(rust: RustFile, name: string, after?: RegExp): string[] {
	const body = fnBody(rust, name, after)
	if (!body) return []
	return [...rust.literal.slice(...body).matchAll(/"([^"]*)"/g)].map((m) => `/${m[1].replace(/\{[^}]*\}/g, ':')}`)
}

// An import or re-export names a symbol without calling it.
const USE_DECLARATION = /\buse\s[^;]*;/g
const FN = /\bfn\s+(\w+)/g
const TOKEN = /\b[A-Za-z_]\w*\b/g

// Names that can refer to an item: not a field (`x.name` without a call, `name: value`), a
// binding with a type (`name: Type`), or a bare use of one of the fn's `locals`.
const references = (text: string, locals = new Set<string>()): string[] =>
	[...text.matchAll(TOKEN)]
		.filter((m) => {
			const after = /^\s*(\(|::|:)?/.exec(text.slice(m.index + m[0].length, m.index + m[0].length + 16))?.[1]
			if (after === ':') return false
			const before = /(\.|::)\s*$/.exec(text.slice(Math.max(0, m.index - 16), m.index))?.[1]
			if (before === '.') return after === '(' || after === '::'
			return before === '::' || after === '(' || !locals.has(m[0])
		})
		.map((m) => m[0])

// Parameters, `let` and `for` bindings and closure parameters of one fn: a use of these names in
// its body is the local, not an item of the same name.
const localNames = (body: string): Set<string> => {
	const signature = body.slice(0, body.indexOf('{') >>> 0)
	const names = [
		...[...signature.matchAll(/(\w+)\s*:(?!:)/g)].map((m) => m[1]),
		...[...body.matchAll(/\b(?:let|for)\s+(?:mut\s+)?(\w+)/g)].map((m) => m[1]),
		...[...body.matchAll(/\|([^|]*)\|/g)].flatMap((m) =>
			m[1].split(',').flatMap((param) => /^\s*(?:mut\s+)?(\w+)/.exec(param)?.[1] ?? []),
		),
	]
	return new Set(names)
}

type FnDef = { name: string; file: string; body: string; start: number; end: number }

const fnDefs = (rust: RustFile): FnDef[] => {
	const code = rust.code.replace(USE_DECLARATION, blank)
	return [...code.matchAll(FN)].map((m) => ({
		name: m[1],
		file: rust.file,
		// Excludes the defining `fn name` so a definition never reaches itself.
		body: code.slice(m.index + m[0].length, itemEnd(code, m.index)),
		start: m.index,
		end: itemEnd(code, m.index),
	}))
}

const reachCache = new WeakMap<Map<string, RustFile>, { reached: Set<string>; fns: FnDef[] }>()

// Every name production code reaches from a binary's `main`, a trait impl's methods (the compiler
// calls those implicitly), or item-level code. Names stand in for items: two items with one name
// are reached together, which is why `symbolProblem` demands a unique name.
function crateIndex(sources: Map<string, RustFile>) {
	const cached = reachCache.get(sources)
	if (cached) return cached
	const fns: FnDef[] = []
	const queue: FnDef[] = []
	const rootTokens: string[] = []
	for (const rust of sources.values()) {
		const mine = fnDefs(rust)
		fns.push(...mine)
		const code = rust.code.replace(USE_DECLARATION, blank)
		const traitImpls = [...code.matchAll(/\bimpl\b[^{;]*?\bfor\b[^{;]*\{/g)].map((m) => [
			m.index,
			itemEnd(code, m.index),
		])
		for (const fn of mine)
			if (
				(fn.name === 'main' && rust.file.endsWith('main.rs')) ||
				traitImpls.some(([a, b]) => fn.start > a && fn.end <= b)
			)
				rootTokens.push(fn.name)
		let outside = code
		for (const fn of mine)
			outside = outside.slice(0, fn.start) + blank(outside.slice(fn.start, fn.end)) + outside.slice(fn.end)
		rootTokens.push(...references(outside))
	}
	const byName = Map.groupBy(fns, (fn) => fn.name)
	const reached = new Set<string>()
	const reach = (token: string) => {
		if (reached.has(token)) return
		reached.add(token)
		for (const fn of byName.get(token) ?? []) queue.push(fn)
	}
	rootTokens.forEach(reach)
	const done = new Set<FnDef>()
	for (let fn = queue.pop(); fn; fn = queue.pop()) {
		if (done.has(fn)) continue
		done.add(fn)
		for (const token of references(fn.body, localNames(fn.body))) reach(token)
	}
	const index = { reached, fns }
	reachCache.set(sources, index)
	return index
}

export type ClientCall = { operation: string; caller: string; reachable: boolean }

// `self.client.<operation>(` calls in `file`, each with the innermost fn that makes it and
// whether production code reaches that fn.
export function clientCalls(sources: Map<string, RustFile>, file: string): ClientCall[] {
	const rust = sources.get(file)
	if (!rust) throw new Error(`${file} is not a production source of the Rust crates`)
	const { reached, fns } = crateIndex(sources)
	const mine = fns.filter((fn) => fn.file === file)
	return [...rust.code.matchAll(/\bself\s*\.\s*client\s*\.\s*(\w+)\s*\(/g)].map((m) => {
		const caller = mine.filter((fn) => fn.start < m.index && m.index < fn.end).at(-1)?.name ?? ''
		return { operation: m[1], caller, reachable: reached.has(caller) }
	})
}

const DEFINITION = (name: string) =>
	new RegExp(`\\b(?:fn|struct|enum|trait|type|const|static|mod|macro_rules!)\\s+${name}\\b`, 'g')

// Why `file:name` is not a built symbol, or undefined when it is defined once and production
// code reaches it.
export function symbolProblem(sources: Map<string, RustFile>, spec: string): string | undefined {
	const m = /^([^:]+\.rs):(\w+)$/.exec(spec)
	if (!m) return `${spec} is not <file.rs>:<name>`
	const [, file, name] = m
	const home = sources.get(file)
	if (!home) return `${file} is not a production source of the Rust crates`
	if (!DEFINITION(name).test(home.code)) return `${name} is not defined in ${file} outside tests`
	let definitions = 0
	for (const rust of sources.values()) definitions += rust.code.match(DEFINITION(name))?.length ?? 0
	if (definitions > 1) return `${name} is defined ${definitions} times, so a use cannot be attributed to ${file}`
	if (!crateIndex(sources).reached.has(name)) return `${name} in ${file} is not reached from production code`
	return undefined
}
