/**
 * Content-derived change identity, so work re-landed under a new sha (rebase, cherry-pick, squash)
 * keeps its id. Line hashes are sorted: `git patch-id` is order-sensitive and so can never match a
 * squash, while a squash still matches per file whenever one branch commit touched that file.
 */
import { createHash } from 'node:crypto'

import { Option, Schema } from 'effect'

import { gitShowArgs, runGit } from './run-git'

const SIMPLE_ESCAPE_KEYS = ['t', 'n', 'r', '"', '\\', 'a', 'b', 'f', 'v'] as const
const SimpleEscapeKey = Schema.Literals(SIMPLE_ESCAPE_KEYS)
const SIMPLE_ESCAPES: Record<(typeof SIMPLE_ESCAPE_KEYS)[number], string> = {
	t: '\t',
	n: '\n',
	r: '\r',
	'"': '"',
	'\\': '\\',
	a: '\x07',
	b: '\b',
	f: '\f',
	v: '\v',
}

export interface ChangeIds {
	changeId?: string
	fileChangeIds: Map<string, string>
}

const NONE: () => ChangeIds = () => ({ fileChangeIds: new Map() })

function contentHash(input: string): string {
	return createHash('sha256').update(input).digest('hex').slice(0, 32)
}

/**
 * Even with `core.quotepath=off` git still quotes paths containing control characters,
 * double quotes, or backslashes; escapes are octal BYTE sequences, so decode to bytes first.
 */
export function unquoteGitPath(path: string): string {
	if (!(path.length >= 2 && path.startsWith('"') && path.endsWith('"'))) return path
	const inner = path.slice(1, -1)
	const bytes: number[] = []
	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i] ?? ''
		if (ch !== '\\') {
			bytes.push(...Buffer.from(ch, 'utf8'))
			continue
		}
		const next = inner[i + 1] ?? ''
		if (next >= '0' && next <= '7') {
			bytes.push(Number.parseInt(inner.slice(i + 1, i + 4), 8))
			i += 3
		} else {
			const escapeKey = Option.getOrUndefined(Schema.decodeUnknownOption(SimpleEscapeKey)(next))
			bytes.push(...Buffer.from(escapeKey === undefined ? next : SIMPLE_ESCAPES[escapeKey], 'utf8'))
			i += 1
		}
	}
	return Buffer.from(bytes).toString('utf8')
}

function parseHeaderPath(payload: string, prefix: 'a/' | 'b/'): string | null {
	// Paths ending in whitespace get a trailing tab terminator in headers.
	const raw = unquoteGitPath(payload.replace(/\t$/, ''))
	if (raw === '/dev/null') return null
	return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
}

/**
 * Forced `--src-prefix/--dst-prefix` beat diff.noprefix / diff.mnemonicPrefix in user config,
 * which otherwise change the header shape per machine.
 */
function changeIdShowArgs(sha: string): string[] {
	return [
		...gitShowArgs(sha),
		'--unified=0',
		'--no-color',
		'--diff-merges=off',
		'--src-prefix=a/',
		'--dst-prefix=b/',
		'--format=',
	]
}

/**
 * `--- `/`+++ ` are headers only between a `diff --git` line and the file's first hunk; content
 * lines forge those prefixes (a deleted `-- SQL comment` renders as `--- SQL comment`).
 */
export function parseChangeIds(patch: string): ChangeIds {
	const lineHashesByFile = new Map<string, string[]>()
	let currentPath: string | undefined
	let pendingMinusPath: string | undefined
	let inFileHeader = false
	for (const line of patch.split('\n')) {
		if (line.startsWith('diff --git ')) {
			inFileHeader = true
			currentPath = undefined
			pendingMinusPath = undefined
			continue
		}
		if (inFileHeader) {
			if (line.startsWith('--- ')) {
				pendingMinusPath = parseHeaderPath(line.slice(4), 'a/') ?? undefined
			} else if (line.startsWith('+++ ')) {
				currentPath = parseHeaderPath(line.slice(4), 'b/') ?? pendingMinusPath
				inFileHeader = false
			}
			// A binary file has no +++ header, so it yields no per-file id.
			continue
		}
		if (currentPath === undefined) continue
		if (line.startsWith('+') || line.startsWith('-')) {
			const hashes = lineHashesByFile.get(currentPath) ?? []
			hashes.push(contentHash(`${currentPath}:${line}`))
			lineHashesByFile.set(currentPath, hashes)
		}
	}

	if (lineHashesByFile.size === 0) return NONE()

	const fileChangeIds = new Map<string, string>()
	for (const [path, hashes] of lineHashesByFile) {
		fileChangeIds.set(path, contentHash(`${path}:${hashes.sort().join(',')}`))
	}
	const changeId = contentHash([...fileChangeIds.values()].sort().join(','))
	return { changeId, fileChangeIds }
}

export async function collectChangeIds(repoRoot: string, sha: string): Promise<ChangeIds> {
	try {
		return parseChangeIds(await runGit(repoRoot, changeIdShowArgs(sha)))
	} catch {
		return NONE()
	}
}
