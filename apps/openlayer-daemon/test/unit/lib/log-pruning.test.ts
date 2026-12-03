import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { pruneLogFiles } from '@/lib/log-pruning'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 10, 24)

let directory: string

async function writeLog(name: string, ageDays: number) {
	const file = path.join(directory, name)
	await writeFile(file, '{}\n')
	const mtime = new Date(NOW - ageDays * DAY_MS)
	await utimes(file, mtime, mtime)
	return file
}

const families = [/^openlayerd-.*\.jsonl$/, /^error-openlayerd-.*\.jsonl$/]

beforeEach(async () => {
	directory = await mkdtemp(path.join(tmpdir(), 'log-pruning-'))
})

afterEach(async () => {
	await rm(directory, { recursive: true, force: true })
})

describe('pruneLogFiles', () => {
	it('deletes files beyond the newest 20 only when they are older than 14 days', async () => {
		// Given 5 logs younger than 14 days, 20 logs 21 to 40 days old, and 5 logs 61 to 65 days old
		for (let day = 1; day <= 20; day++) await writeLog(`openlayerd-old-${day}.jsonl`, day + 20)
		for (let i = 1; i <= 5; i++) await writeLog(`openlayerd-older-${i}.jsonl`, 60 + i)
		for (let i = 1; i <= 5; i++) await writeLog(`openlayerd-recent-${i}.jsonl`, i)

		// When pruning runs
		await pruneLogFiles({ directory, families, keep: [], now: NOW })

		// Then the newest 20 survive: the 5 recent logs and the 15 logs 21 to 35 days old
		const remaining = (await readdir(directory)).sort()
		expect(remaining).toHaveLength(20)
		expect(remaining.filter((name) => name.startsWith('openlayerd-recent-'))).toHaveLength(5)
		expect(remaining.some((name) => name.startsWith('openlayerd-older-'))).toBe(false)
	})

	it('keeps every file younger than 14 days even beyond the newest 20', async () => {
		// Given 30 logs, all younger than 14 days
		for (let i = 0; i < 30; i++) await writeLog(`openlayerd-${i}.jsonl`, i * 0.4)

		await pruneLogFiles({ directory, families, keep: [], now: NOW })

		// Then nothing is deleted
		expect(await readdir(directory)).toHaveLength(30)
	})

	it('keeps the newest 20 even when every file is older than 14 days', async () => {
		// Given 25 logs, all older than 14 days
		for (let i = 0; i < 25; i++) await writeLog(`openlayerd-${i}.jsonl`, 30 + i)

		await pruneLogFiles({ directory, families, keep: [], now: NOW })

		// Then the 20 newest (30 to 49 days old) remain
		const remaining = await readdir(directory)
		expect(remaining).toHaveLength(20)
		expect(remaining).toContain('openlayerd-19.jsonl')
		expect(remaining).not.toContain('openlayerd-20.jsonl')
	})

	it('counts each family on its own and leaves unrelated files and the current files alone', async () => {
		// Given 25 old error logs, 3 old info logs, an unrelated old file, and an old file the process holds open
		for (let i = 0; i < 25; i++) await writeLog(`error-openlayerd-${i}.jsonl`, 30 + i)
		for (let i = 0; i < 3; i++) await writeLog(`openlayerd-${i}.jsonl`, 100 + i)
		await writeLog('codex-provider-logs.jsonl', 400)
		const current = await writeLog('openlayerd-current.jsonl', 500)
		for (let i = 3; i < 25; i++) await writeLog(`openlayerd-${i}.jsonl`, 100 + i)

		const deleted = await pruneLogFiles({ directory, families, keep: [current], now: NOW })

		// Then 5 error logs and 5 info logs are deleted, and the unrelated and current files remain
		const remaining = await readdir(directory)
		expect(deleted).toHaveLength(10)
		expect(remaining).toContain('codex-provider-logs.jsonl')
		expect(remaining).toContain('openlayerd-current.jsonl')
		expect(remaining.filter((name) => name.startsWith('error-openlayerd-'))).toHaveLength(20)
	})

	it('does nothing when the directory does not exist', async () => {
		await expect(
			pruneLogFiles({ directory: path.join(directory, 'missing'), families, keep: [], now: NOW }),
		).resolves.toEqual([])
	})
})
