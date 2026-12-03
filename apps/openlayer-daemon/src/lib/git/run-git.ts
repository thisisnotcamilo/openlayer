import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const GIT_COMMAND_TIMEOUT_MS = 10_000
const GIT_MAX_BUFFER = 16 * 1024 * 1024
const ORIGIN_REF_PREFIX = 'refs/remotes/origin/'

export async function runGit(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execFileAsync('git', args, {
		cwd,
		timeout: GIT_COMMAND_TIMEOUT_MS,
		maxBuffer: GIT_MAX_BUFFER,
		encoding: 'utf8',
	})
	return stdout
}

export function tryRunGit(cwd: string, args: string[]): Promise<string | undefined> {
	return runGit(cwd, args).then(
		(stdout) => stdout.trim(),
		() => undefined,
	)
}

/**
 * `origin/HEAD` is a local ref created at clone time: stale if the remote default changed since,
 * and absent in repos that were `git init`ed rather than cloned.
 */
export async function resolveDefaultBranch(repoRoot: string): Promise<string | undefined> {
	const ref = await tryRunGit(repoRoot, ['symbolic-ref', `${ORIGIN_REF_PREFIX}HEAD`])
	if (!ref?.startsWith(ORIGIN_REF_PREFIX) || ref.length === ORIGIN_REF_PREFIX.length) return undefined
	return ref.slice(ORIGIN_REF_PREFIX.length)
}

/**
 * quotepath=off keeps non-ASCII paths literal so every pass sees the same paths. With
 * `log.showSignature=true`, porcelain `git show` prints verification lines before the output.
 */
export function gitShowArgs(sha: string): string[] {
	return ['-c', 'core.quotepath=off', 'show', sha, '--no-renames', '--no-show-signature']
}
