import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

const checkScript = join(import.meta.dirname, 'check-denylist.sh')
const identity = { name: 'Dev', email: 'dev@example.test' }

function git(cwd: string, ...args: string[]) {
	const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
	if (result.status !== 0) throw new Error(result.stderr)
}

function repositoryWithDenylist(): string {
	const root = mkdtempSync(join(tmpdir(), 'check-denylist-'))
	git(root, 'init', '-q')
	git(root, 'config', 'user.name', identity.name)
	git(root, 'config', 'user.email', identity.email)
	git(root, 'config', 'commit.gpgsign', 'false')
	mkdirSync(join(root, 'scripts'))
	cpSync(checkScript, join(root, 'scripts/check-denylist.sh'))
	mkdirSync(join(root, 'deploy/instances'), { recursive: true })
	writeFileSync(join(root, 'deploy/instances/denylist'), '# private\n(?i)acmeclient\n')
	writeFileSync(join(root, '.gitignore'), '/deploy/instances/\n')
	git(root, 'add', '.')
	git(root, 'commit', '-qm', 'chore: start')
	return root
}

function runCheck(cwd: string) {
	return spawnSync('bash', ['scripts/check-denylist.sh'], { cwd, encoding: 'utf8' })
}

describe('check-denylist.sh', () => {
	test('passes a repository whose tree and history are clean', () => {
		// Given a repository with no private string anywhere
		const root = repositoryWithDenylist()
		// When the check runs, then it passes
		const result = runCheck(root)
		expect(result.status).toBe(0)
		rmSync(root, { recursive: true, force: true })
	})

	test('fails on a private string that was committed and later deleted', () => {
		// Given a file that named a client in one commit and was deleted in the next
		const root = repositoryWithDenylist()
		writeFileSync(join(root, 'notes.md'), 'deploys for AcmeClient\n')
		git(root, 'add', 'notes.md')
		git(root, 'commit', '-qm', 'docs: add notes')
		git(root, 'rm', '-q', 'notes.md')
		git(root, 'commit', '-qm', 'docs: drop notes')
		// When the check runs, then it fails and names the commit that added the string
		const result = runCheck(root)
		expect(result.status).toBe(1)
		expect(result.stdout).toMatch(/^[0-9a-f]{12}: \+deploys for AcmeClient$/m)
		rmSync(root, { recursive: true, force: true })
	})

	test('fails on a private string in commit metadata', () => {
		// Given a commit authored with an address at a denylisted client
		const root = repositoryWithDenylist()
		writeFileSync(join(root, 'readme.md'), 'hello\n')
		git(root, 'add', 'readme.md')
		git(root, '-c', 'user.email=dev@acmeclient.test', 'commit', '-qm', 'docs: add readme')
		// When the check runs, then it fails on the author line
		const result = runCheck(root)
		expect(result.status).toBe(1)
		expect(result.stdout).toContain('author Dev <dev@acmeclient.test>')
		rmSync(root, { recursive: true, force: true })
	})
})
