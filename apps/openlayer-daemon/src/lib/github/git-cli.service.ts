import { Context, Effect, Layer } from 'effect'

import { parseGithubRemote } from '@/lib/git/remote-url'
import { resolveDefaultBranch, tryRunGit } from '@/lib/git/run-git'

import type { GithubRepoRef } from './github.types'

export interface GitCliService {
	isGitRepo: (args: { dir: string }) => Effect.Effect<boolean>
	currentBranch: (args: { dir: string }) => Effect.Effect<string | undefined>
	isDefaultBranch: (args: { dir: string; branch: string }) => Effect.Effect<boolean>
	originOwnerRepo: (args: { dir: string }) => Effect.Effect<GithubRepoRef | undefined>
}

export class GitCli extends Context.Service<GitCli, GitCliService>()('GitCli') {}

const git = (dir: string, args: string[]): Effect.Effect<string | undefined> =>
	Effect.promise(() => tryRunGit(dir, args)).pipe(
		Effect.withSpan('git_cli.exec', { attributes: { 'git.args': args.join(' ') } }),
	)

export const GitCliLive = Layer.succeed(GitCli, {
	isGitRepo: ({ dir }) => git(dir, ['rev-parse', '--git-dir']).pipe(Effect.map((out) => out !== undefined)),

	currentBranch: ({ dir }) =>
		git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).pipe(
			Effect.map((branch) => (branch && branch !== 'HEAD' ? branch : undefined)),
		),

	isDefaultBranch: ({ dir, branch }) =>
		Effect.promise(() => resolveDefaultBranch(dir)).pipe(
			Effect.map((def) => def !== undefined && def.toLowerCase() === branch.toLowerCase()),
		),

	originOwnerRepo: ({ dir }) =>
		git(dir, ['remote', 'get-url', 'origin']).pipe(
			Effect.map((stdout) => (stdout !== undefined ? parseGithubRemote(stdout) : undefined)),
		),
})
