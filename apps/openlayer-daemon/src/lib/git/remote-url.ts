import type { GithubRepoRef } from '@/lib/github/github.types'

const REPO_FULL_NAME_MAX = 512

function parseRemoteUrl(remoteUrl: string): { host: string; path: string } | undefined {
	const url = remoteUrl.trim()
	const match = url.match(/^[^/@]+@([^:/]+):(.+)$/) ?? url.match(/^(?:ssh|git|https?):\/\/([^/]+)\/(.+)$/)
	const [, authority, rawPath] = match ?? []
	if (authority === undefined || rawPath === undefined) return undefined
	const host = authority.replace(/^.*@/, '').replace(/:\d+$/, '')
	const path = rawPath
		.replace(/^\/+/, '')
		.replace(/\/+$/, '')
		.replace(/\.git$/, '')
	return { host, path }
}

export function parseRepoFullName(remoteUrl: string): string | undefined {
	const path = parseRemoteUrl(remoteUrl)?.path
	if (path === undefined || !path.includes('/')) return undefined
	return path.slice(0, REPO_FULL_NAME_MAX)
}

export function parseGithubRemote(remoteUrl: string): GithubRepoRef | undefined {
	const remote = parseRemoteUrl(remoteUrl)
	if (remote?.host !== 'github.com') return undefined
	const [owner, repo, ...rest] = remote.path.split('/')
	if (!owner || !repo || rest.length > 0) return undefined
	return { owner, repo }
}
