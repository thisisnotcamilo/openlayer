import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { fileStore } from '../src/file-store'

let root: string

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'auth-client-file-store-'))
})

afterEach(async () => {
	await rm(root, { recursive: true, force: true })
})

it('writes the session 0600 in a 0700 directory and reads it back', async () => {
	// Given a session directory that already exists with a loose mode
	const directory = join(root, 'openlayer')
	await mkdir(directory, { mode: 0o755 })
	const path = join(directory, 'session.json')
	const store = fileStore(path)
	// When a session is written
	await store.write({ session: 'ols_secret' })
	// Then only the owner can reach it, and it reads back whole
	expect((await stat(directory)).mode & 0o777).toBe(0o700)
	expect((await stat(path)).mode & 0o777).toBe(0o600)
	expect(await fileStore(path).read()).toEqual({ session: 'ols_secret' })
})

it('reads nothing after clear and for a missing file', async () => {
	const store = fileStore(join(root, 'nested', 'session.json'))
	expect(await store.read()).toBeNull()
	await store.write({ session: 'ols_secret' })
	await store.clear()
	expect(await store.read()).toBeNull()
})
