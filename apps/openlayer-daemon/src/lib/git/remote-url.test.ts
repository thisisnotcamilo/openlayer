import { describe, expect, test } from 'vitest'

import { parseGithubRemote, parseRepoFullName } from './remote-url'

describe('parseGithubRemote', () => {
	test('parses an https remote, with or without a trailing .git', () => {
		expect(parseGithubRemote('https://github.com/humanlayer/syncopate.git')).toEqual({
			owner: 'humanlayer',
			repo: 'syncopate',
		})
		expect(parseGithubRemote('https://github.com/humanlayer/syncopate')).toEqual({
			owner: 'humanlayer',
			repo: 'syncopate',
		})
	})

	test('parses an https remote carrying a userinfo prefix (token-in-url)', () => {
		expect(parseGithubRemote('https://x-access-token:ghs_abc@github.com/owner/repo.git')).toEqual({
			owner: 'owner',
			repo: 'repo',
		})
	})

	test('parses scp-style and ssh:// remotes', () => {
		expect(parseGithubRemote('git@github.com:owner/repo.git')).toEqual({ owner: 'owner', repo: 'repo' })
		expect(parseGithubRemote('ssh://git@github.com/owner/repo')).toEqual({ owner: 'owner', repo: 'repo' })
	})

	test('tolerates a trailing newline from git stdout', () => {
		expect(parseGithubRemote('https://github.com/owner/repo.git\n')).toEqual({ owner: 'owner', repo: 'repo' })
	})

	test('rejects non-github.com hosts (v1 is github.com-scoped)', () => {
		expect(parseGithubRemote('https://gitlab.com/owner/repo.git')).toBeUndefined()
		expect(parseGithubRemote('git@github.example.com:owner/repo.git')).toBeUndefined()
		expect(parseGithubRemote('https://github.example.com/owner/repo.git')).toBeUndefined()
		expect(parseGithubRemote('not a url')).toBeUndefined()
	})
})

describe('parseRepoFullName', () => {
	test('parses ssh scp-like remotes', () => {
		expect(parseRepoFullName('git@github.com:humanlayer/syncopate.git')).toBe('humanlayer/syncopate')
		expect(parseRepoFullName('git@github.com:humanlayer/syncopate')).toBe('humanlayer/syncopate')
	})

	test('parses https remotes with and without .git', () => {
		expect(parseRepoFullName('https://github.com/humanlayer/syncopate.git')).toBe('humanlayer/syncopate')
		expect(parseRepoFullName('https://github.com/humanlayer/syncopate')).toBe('humanlayer/syncopate')
	})

	test('parses ssh:// url-form remotes', () => {
		expect(parseRepoFullName('ssh://git@github.com/humanlayer/syncopate.git')).toBe('humanlayer/syncopate')
	})

	test('preserves nested groups', () => {
		expect(parseRepoFullName('git@gitlab.com:group/subgroup/repo.git')).toBe('group/subgroup/repo')
	})

	test('returns undefined for unparseable remotes', () => {
		expect(parseRepoFullName('not-a-remote-url')).toBeUndefined()
		expect(parseRepoFullName('https://github.com/onlyowner')).toBeUndefined()
	})
})
