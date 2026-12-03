import { JOURNAL_MAX_AGE_MS } from '@openlayer/git-attribution'

import { collectChangeIds, unquoteGitPath } from './change-identity'
import { parseRepoFullName } from './remote-url'
import { gitShowArgs, resolveDefaultBranch, runGit } from './run-git'

/**
 * Bump when the capture algorithm changes. Persisted per-row so trend charts never silently shift
 * when the algorithm evolves. Read paths must exclude merge rows (the `authored_commits` view).
 */
export const CAPTURE_ALGORITHM_VERSION = 3

const MAX_COMMITS = 200
/** Equal to the authorship journal's retention: any commit attribution could claim is within it. */
const FIRST_SCAN_LOOKBACK_MS = JOURNAL_MAX_AGE_MS
const MAX_FILE_STATS = 500
const SUBJECT_MAX = 512
const BODY_MAX = 10_000
const BRANCH_MAX = 512
const AUTHOR_MAX = 512
const REMOTE_URL_MAX = 2048

// Control-char delimiters make the git-show header immune to commit-message content.
const FIELD_SEPARATOR = '\x1f'
const HEADER_TERMINATOR = '\x1e'

const SHOW_FORMAT = '%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cI%x1f%s%x1f%b%x1e'

// Claude Code's default co-author trailer. `.` excludes newlines so the match stays on one line.
const CO_AUTHOR_REGEX = /co-authored-by:.*(claude|noreply@anthropic\.com)/i

const SHA_REGEX = /^[0-9a-f]{40,64}$/

interface CommitFileStat {
	path: string
	additions: number
	deletions: number
	binary?: boolean
	changeId?: string
}

export interface CollectedCommit {
	sha: string
	parentShas: string[]
	branch?: string
	repoRemoteUrl?: string
	repoFullName?: string
	repoDirectory?: string
	subject: string
	body?: string
	authorName?: string
	authorEmail?: string
	authoredAt?: number
	committedAt: number
	additions: number
	deletions: number
	filesChanged: number
	fileStats?: CommitFileStat[]
	coAuthoredByAgent: boolean
	captureAlgorithmVersion: number
	changeId?: string
	isPrimaryBranch?: boolean
	authorMatchesDaemonUser?: boolean
}

type ParsedCommit = Omit<
	CollectedCommit,
	| 'branch'
	| 'repoRemoteUrl'
	| 'repoFullName'
	| 'repoDirectory'
	| 'captureAlgorithmVersion'
	| 'changeId'
	| 'isPrimaryBranch'
	| 'authorMatchesDaemonUser'
>

/**
 * On an unborn HEAD `git rev-parse HEAD` fails with "fatal: ambiguous argument 'HEAD': unknown
 * revision ...". Any other failure (index lock, timeout, corruption) is transient and must NOT be
 * mistaken for an empty repo.
 */
const UNBORN_HEAD_REGEX = /unknown revision|ambiguous argument|bad revision/i

export function isUnbornHeadError(error: unknown): boolean {
	if (error && typeof error === 'object') {
		const e = error as { stderr?: unknown; message?: unknown }
		for (const stream of [e.stderr, e.message]) {
			if (typeof stream === 'string' && UNBORN_HEAD_REGEX.test(stream)) return true
		}
	}
	return false
}

type HeadResolution = { kind: 'sha'; sha: string } | { kind: 'empty' } | { kind: 'skip' }

async function resolveHead(repoRoot: string): Promise<HeadResolution> {
	try {
		const sha = (await runGit(repoRoot, ['rev-parse', 'HEAD'])).trim()
		return SHA_REGEX.test(sha) ? { kind: 'sha', sha } : { kind: 'skip' }
	} catch (error) {
		return isUnbornHeadError(error) ? { kind: 'empty' } : { kind: 'skip' }
	}
}

async function resolveBranch(repoRoot: string): Promise<string | undefined> {
	try {
		const branch = (await runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
		if (branch.length === 0 || branch === 'HEAD') return undefined
		return branch.slice(0, BRANCH_MAX)
	} catch {
		return undefined
	}
}

async function resolveUserEmail(repoRoot: string): Promise<string | undefined> {
	try {
		const email = (await runGit(repoRoot, ['config', 'user.email'])).trim()
		return email.length > 0 ? email : undefined
	} catch {
		return undefined
	}
}

export function emailsMatch(a: string | undefined, b: string | undefined): boolean | undefined {
	if (a === undefined || b === undefined) return undefined
	return a.trim().toLowerCase() === b.trim().toLowerCase()
}

export function computeIsPrimaryBranch(
	branch: string | undefined,
	defaultBranch: string | undefined,
): boolean | undefined {
	if (branch === undefined || defaultBranch === undefined) return undefined
	return branch === defaultBranch
}

/**
 * git ≥2.43 generates a "Reapply " subject for a revert-of-a-revert. The generated body line is also
 * required so a hand-typed "Revert to old behavior" subject alone stays a normal, counted commit.
 */
export function isRevertCommit(subject: string, body: string | undefined): boolean {
	return (
		(subject.startsWith('Revert ') || subject.startsWith('Reapply ')) &&
		/This reverts commit [0-9a-f]{7,64}/.test(body ?? '')
	)
}

async function resolveRemoteUrl(repoRoot: string): Promise<string | undefined> {
	try {
		const url = (await runGit(repoRoot, ['remote', 'get-url', 'origin'])).trim()
		return url.length > 0 ? url.slice(0, REMOTE_URL_MAX) : undefined
	} catch {
		return undefined
	}
}

/**
 * An https origin can carry `user:token@host` (a PAT baked into the remote), which must never reach
 * stored metrics. An unparseable URL with `@` before the first `/` is dropped, since a
 * userinfo-looking secret could hide in it.
 */
export function sanitizeRemoteUrl(raw: string): string | undefined {
	const url = raw.trim()
	if (url.length === 0) return undefined
	try {
		const parsed = new URL(url)
		parsed.username = ''
		parsed.password = ''
		return parsed.toString().slice(0, REMOTE_URL_MAX)
	} catch {
		const firstSlash = url.indexOf('/')
		const authority = firstSlash === -1 ? url : url.slice(0, firstSlash)
		if (authority.includes('@')) return undefined
		return url.slice(0, REMOTE_URL_MAX)
	}
}

export function parseCommitShow(raw: string): ParsedCommit | null {
	// The LAST terminator, so a body that itself contains that byte cannot truncate the header early.
	const headerEnd = raw.lastIndexOf(HEADER_TERMINATOR)
	if (headerEnd === -1) return null

	const header = raw.slice(0, headerEnd)
	const numstatBlock = raw.slice(headerEnd + 1)

	const fields = header.split(FIELD_SEPARATOR)
	if (fields.length < 8) return null
	// A body could in theory contain the unit separator; rejoin any trailing fields.
	const [
		shaRaw = '',
		parentsRaw = '',
		authorName = '',
		authorEmail = '',
		authoredIso = '',
		committedIso = '',
		subjectRaw = '',
		...bodyParts
	] = fields
	const sha = shaRaw.trim()
	const bodyRaw = bodyParts.join(FIELD_SEPARATOR)

	if (!SHA_REGEX.test(sha)) return null

	const committedMs = Date.parse(committedIso)
	if (Number.isNaN(committedMs)) return null
	const authoredMs = Date.parse(authoredIso)

	const parentShas = parentsRaw.trim().length > 0 ? parentsRaw.trim().split(/\s+/).slice(0, 16) : []

	// numstat prints "-" counts for a binary file.
	const allStats: CommitFileStat[] = []
	let additions = 0
	let deletions = 0
	for (const line of numstatBlock.split('\n')) {
		if (line.length === 0) continue
		const parts = line.split('\t')
		if (parts.length < 3) continue
		const [addStr = '', delStr = '', ...pathParts] = parts
		const path = pathParts.join('\t')
		if (path.length === 0) continue
		const binary = addStr === '-' || delStr === '-'
		if (binary) {
			allStats.push({ path, additions: 0, deletions: 0, binary: true })
			continue
		}
		const add = Number.parseInt(addStr, 10)
		const del = Number.parseInt(delStr, 10)
		if (Number.isNaN(add) || Number.isNaN(del)) continue
		additions += add
		deletions += del
		allStats.push({ path, additions: add, deletions: del })
	}

	const filesChanged = allStats.length
	const fileStats = filesChanged > 0 ? allStats.slice(0, MAX_FILE_STATS) : undefined

	return {
		sha,
		parentShas,
		subject: subjectRaw.slice(0, SUBJECT_MAX),
		body: bodyRaw.length > 0 ? bodyRaw.slice(0, BODY_MAX) : undefined,
		authorName: authorName.length > 0 ? authorName.slice(0, AUTHOR_MAX) : undefined,
		authorEmail: authorEmail.length > 0 ? authorEmail.slice(0, AUTHOR_MAX) : undefined,
		authoredAt: Number.isNaN(authoredMs) ? undefined : authoredMs,
		committedAt: committedMs,
		additions,
		deletions,
		filesChanged,
		fileStats,
		coAuthoredByAgent: CO_AUTHOR_REGEX.test(bodyRaw),
	}
}

export async function getAddedLines(repoRoot: string, sha: string): Promise<string[]> {
	try {
		const raw = await runGit(repoRoot, [...gitShowArgs(sha), '--unified=0', '--no-color', '--format='])
		const added: string[] = []
		for (const line of raw.split('\n')) {
			if (line.startsWith('+') && !line.startsWith('+++')) added.push(line.slice(1))
		}
		return added
	} catch {
		return []
	}
}

/**
 * `execFailures` counts exec-level failures (spawn, timeout, maxBuffer), which are usually systemic
 * and retried, unlike malformed commits, which are permanently skippable.
 */
async function collectShas(
	repoRoot: string,
	shas: string[],
): Promise<{ commits: CollectedCommit[]; execFailures: number }> {
	// Persist only the credential-stripped url so tokens never leak into metrics.
	const [branch, rawRemoteUrl, defaultBranch, daemonUserEmail] = await Promise.all([
		resolveBranch(repoRoot),
		resolveRemoteUrl(repoRoot),
		resolveDefaultBranch(repoRoot).then((name) => name?.slice(0, BRANCH_MAX)),
		resolveUserEmail(repoRoot),
	])
	const repoRemoteUrl = rawRemoteUrl !== undefined ? sanitizeRemoteUrl(rawRemoteUrl) : undefined
	const repoFullName = rawRemoteUrl !== undefined ? parseRepoFullName(rawRemoteUrl) : undefined
	const isPrimaryBranch = computeIsPrimaryBranch(branch, defaultBranch)

	const commits: CollectedCommit[] = []
	let execFailures = 0
	for (const sha of shas) {
		try {
			const raw = await runGit(repoRoot, [
				...gitShowArgs(sha),
				'--numstat',
				// For merges `git show --numstat` falls back to the FIRST-PARENT diff (even with
				// --diff-merges=cc), recording the whole incoming branch as the merger's additions.
				'--diff-merges=off',
				'--date=iso-strict',
				`--format=${SHOW_FORMAT}`,
			])
			let parsed = parseCommitShow(raw)
			if (parsed === null) continue
			// Counting a revert's deletions, and the reland's re-additions, inflates both sides of a
			// revert cycle.
			const revert = isRevertCommit(parsed.subject, parsed.body)
			if (revert) {
				parsed = { ...parsed, additions: 0, deletions: 0, filesChanged: 0, fileStats: undefined }
			}
			const { changeId, fileChangeIds } = revert
				? { changeId: undefined, fileChangeIds: new Map<string, string>() }
				: await collectChangeIds(repoRoot, sha)
			const fileStats =
				parsed.fileStats && fileChangeIds.size > 0
					? parsed.fileStats.map((f) => {
							// Numstat still quotes control-char paths even with quotepath=off;
							// the patch-header side is unquoted by the parser, so bridge here.
							const id = fileChangeIds.get(f.path) ?? fileChangeIds.get(unquoteGitPath(f.path))
							return id === undefined ? f : { ...f, changeId: id }
						})
					: parsed.fileStats
			commits.push({
				...parsed,
				fileStats,
				branch,
				repoRemoteUrl,
				repoFullName,
				repoDirectory: repoRoot,
				captureAlgorithmVersion: CAPTURE_ALGORITHM_VERSION,
				changeId,
				isPrimaryBranch,
				authorMatchesDaemonUser: emailsMatch(parsed.authorEmail, daemonUserEmail),
			})
		} catch {
			execFailures++
		}
	}
	return { commits, execFailures }
}

/** Only sha-shaped lines are kept: these values are re-embedded in later git argv positions. */
async function revListReverse(repoRoot: string, range: string, extraArgs: string[] = []): Promise<string[]> {
	return (await runGit(repoRoot, ['rev-list', '--reverse', ...extraArgs, range]))
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => SHA_REGEX.test(line))
}

async function countRange(repoRoot: string, range: string, opts: { firstParent?: boolean } = {}): Promise<number> {
	const args = ['rev-list', '--count']
	if (opts.firstParent) args.push('--first-parent')
	args.push(range)
	const count = Number.parseInt((await runGit(repoRoot, args)).trim(), 10)
	if (!Number.isFinite(count) || count < 0) throw new Error(`unparseable rev-list --count output for ${range}`)
	return count
}

/** Like `--max-count`, `--skip` is a limiting option git applies BEFORE `--reverse`. */
async function revListOldest(
	repoRoot: string,
	range: string,
	total: number,
	limit: number,
	extraArgs: string[] = [],
): Promise<string[]> {
	const skip = Math.max(0, total - limit)
	return revListReverse(repoRoot, range, skip > 0 ? [...extraArgs, `--skip=${skip}`] : extraArgs)
}

/**
 * The regex gate doubles as the argv-injection guard: callers embed accepted values in rev-list
 * ranges, and a crafted value starting with `-` would otherwise parse as a git flag.
 */
async function commitExists(repoRoot: string, sha: string): Promise<boolean> {
	if (!SHA_REGEX.test(sha)) return false
	try {
		await runGit(repoRoot, ['cat-file', '-e', `${sha}^{commit}`])
		return true
	} catch {
		return false
	}
}

/**
 * `watermark` is where the next scan resumes. Commits recorded by EARLIER scans can re-list after a
 * branch switch, so correctness rests on the server's (org, sha) insert-dedup. Do NOT remove that dedup.
 */
export type WatchScanResult =
	| {
			kind: 'advanced'
			commits: CollectedCommit[]
			watermark: string
			/** The watermark has moved past these, so they are never revisited; the caller must surface it. */
			dropped: number
			skipped: number
	  }
	/** git show failed for the entire window, so the watermark stays put and the next scan retries. */
	| { kind: 'held'; watermark: string }
	| { kind: 'unchanged'; watermark: string }

/**
 * When a single merge's closure exceeds `maxCommits`, progress requires advancing past it whole;
 * the NEWEST slice is kept, which holds the merge commit, and the old imported history is dropped.
 */
const FORCED_CLOSURE_CAP_MULTIPLIER = 5

/**
 * With worktree-per-task the task's FIRST commits land before the repo is watched, so the first
 * scan collects a bounded recent window instead of starting at HEAD.
 */
async function collectFirstScanWindow(repoRoot: string, headSha: string, cap: number): Promise<WatchScanResult | null> {
	const cutoff = new Date(Date.now() - FIRST_SCAN_LOOKBACK_MS).toISOString()
	const recentShas = await revListReverse(repoRoot, headSha, [`--max-count=${cap}`, `--since=${cutoff}`])
	if (recentShas.length === 0) {
		return { kind: 'advanced', commits: [], watermark: headSha, dropped: 0, skipped: 0 }
	}
	const { commits, execFailures } = await collectShas(repoRoot, recentShas)
	if (commits.length === 0 && execFailures > 0) return null
	return {
		kind: 'advanced',
		commits,
		watermark: headSha,
		dropped: 0,
		skipped: recentShas.length - commits.length,
	}
}

/**
 * Only the OLDEST `cap` spine entries can qualify, since spine[k]'s closure contains spine[0..k].
 * Returns the newest of them whose closure fits the cap, or the oldest when none does.
 */
async function findSpineCut(
	repoRoot: string,
	since: string,
	range: string,
	cap: number,
): Promise<{ cut: string; cutClosure: number } | undefined> {
	const spineTotal = await countRange(repoRoot, range, { firstParent: true })
	const spine = await revListOldest(repoRoot, range, spineTotal, cap, ['--first-parent'])
	const oldest = spine[0]
	if (oldest === undefined) return undefined
	let best = { cut: oldest, cutClosure: await countRange(repoRoot, `${since}..${oldest}`) }
	if (best.cutClosure > cap) return best
	let lo = 1
	let hi = spine.length - 1
	while (lo <= hi) {
		const mid = (lo + hi) >> 1
		const midSha = spine[mid]
		if (midSha === undefined) break
		const count = await countRange(repoRoot, `${since}..${midSha}`)
		if (count <= cap) {
			best = { cut: midSha, cutClosure: count }
			lo = mid + 1
		} else {
			hi = mid - 1
		}
	}
	return best
}

async function collectWindow(
	repoRoot: string,
	since: string,
	shas: string[],
	watermark: string,
	dropped: number,
): Promise<WatchScanResult> {
	const { commits, execFailures } = await collectShas(repoRoot, shas)
	if (commits.length === 0 && execFailures > 0) return { kind: 'held', watermark: since }
	return { kind: 'advanced', commits, watermark, dropped, skipped: shas.length - commits.length }
}

/**
 * rev-list output is date-interleaved across parallel branches, so the Nth-oldest commit of a
 * capped window does not dominate the other N-1 and resuming from it never drains the window. An
 * over-cap window is cut instead at the newest FIRST-PARENT commit whose ancestry closure fits the
 * cap, since a first-parent commit dominates everything merged beneath it.
 */
export async function collectCommitsForWatch(
	repoRoot: string,
	sinceSha: string | null,
	maxCommits: number = MAX_COMMITS,
): Promise<WatchScanResult | null> {
	const cap = Math.max(1, Math.floor(maxCommits) || 1)

	const head = await resolveHead(repoRoot)
	if (head.kind !== 'sha') return null

	// The stored watermark crosses the DB boundary: never trust its shape before embedding it in a range.
	const since = sinceSha !== null && (await commitExists(repoRoot, sinceSha)) ? sinceSha : null
	if (since === null) return collectFirstScanWindow(repoRoot, head.sha, cap)
	if (since === head.sha) return { kind: 'unchanged', watermark: since }

	// Pin the range to the resolved HEAD sha (not the literal 'HEAD') so a commit landing
	// mid-scan cannot outrun the watermark we return.
	const range = `${since}..${head.sha}`

	// Count before listing: a count's stdout is constant-size, so a huge window cannot overflow the exec buffer.
	const total = await countRange(repoRoot, range)
	// Empty window with since != HEAD: HEAD moved backwards (reset). Hold position, since new
	// commits on the reset base will show up in since..HEAD as soon as they exist.
	if (total === 0) return { kind: 'unchanged', watermark: since }

	if (total <= cap) return collectWindow(repoRoot, since, await revListReverse(repoRoot, range), head.sha, 0)

	const spineCut = await findSpineCut(repoRoot, since, range, cap)
	if (spineCut === undefined) return { kind: 'unchanged', watermark: since }
	const { cut, cutClosure } = spineCut

	const ceiling = cap * FORCED_CLOSURE_CAP_MULTIPLIER
	const dropped = Math.max(0, cutClosure - ceiling)
	const windowShas = await revListReverse(
		repoRoot,
		`${since}..${cut}`,
		dropped > 0 ? [`--max-count=${ceiling}`] : [], // --max-count keeps the NEWEST n, then reverses
	)
	return collectWindow(repoRoot, since, windowShas, cut, dropped)
}
