import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

import { describe, expect, test } from 'vitest'

import { ORPHAN_CHECK_INTERVAL_MS } from '../../src/lib/orphan-detection'

const CI = !!process.env.CI
// A few seconds: the child's bun startup plus one check interval, with room for a loaded machine.
const ORPHAN_EXIT_LIMIT_MS = ORPHAN_CHECK_INTERVAL_MS + 3000

async function readFirstLine(stream: NodeJS.ReadableStream): Promise<string> {
	return new Promise((resolve) => {
		let output = ''
		stream.setEncoding('utf-8')
		stream.on('data', (chunk) => {
			output += chunk
			if (output.includes('\n')) resolve(output.split('\n')[0] ?? '')
		})
		stream.on('end', () => resolve(output.split('\n')[0] ?? ''))
	})
}

async function waitForFileContent(filePath: string, expected: string, timeoutMs: number) {
	const startedAt = Date.now()

	while (Date.now() - startedAt < timeoutMs) {
		const contents = await readFile(filePath, 'utf8').catch(() => '')
		if (contents === expected) {
			return
		}

		await setTimeout(50)
	}

	const contents = await readFile(filePath, 'utf8').catch(() => '')
	expect(contents).toBe(expected)
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
	const startedAt = Date.now()

	while (Date.now() - startedAt < timeoutMs) {
		try {
			process.kill(pid, 0)
		} catch {
			return true
		}

		await setTimeout(50)
	}

	return false
}

async function killIfRunning(pid: number) {
	try {
		process.kill(pid, 'SIGKILL')
	} catch {
		return
	}

	await waitForProcessExit(pid, 1000)
}

/**
 * A parent that spawns a child the way the desktop app spawns the daemon: with its own pid in
 * OPENLAYER_DAEMON_PARENT_PID when opted in. The child starts detection the way start.ts does.
 */
async function spawnChildThroughParent(options: { declareParent: boolean; detectionDelayMs?: number }) {
	const dir = await mkdtemp(join(tmpdir(), 'openlayer-orphan-'))
	const readyMarker = join(dir, 'ready.txt')
	const orphanedMarker = join(dir, 'orphaned.txt')
	const childScript = `
		import { writeFileSync } from 'node:fs'
		import { parentPidFrom, startOrphanDetection } from './src/lib/orphan-detection'

		setTimeout(() => {
			startOrphanDetection(() => {
				writeFileSync(${JSON.stringify(orphanedMarker)}, 'orphaned')
				process.exit(0)
			}, parentPidFrom(process.env.OPENLAYER_DAEMON_PARENT_PID))
		}, ${options.detectionDelayMs ?? 0})

		writeFileSync(${JSON.stringify(readyMarker)}, 'ready')
		setInterval(() => {}, 1000)
	`
	const parentScript = `
		const { spawn } = await import('node:child_process')
		const env = { ...process.env }
		delete env.OPENLAYER_DAEMON_PARENT_PID
		if (${options.declareParent}) env.OPENLAYER_DAEMON_PARENT_PID = String(process.pid)
		const child = spawn('bun', ['--eval', ${JSON.stringify(childScript)}], {
			cwd: ${JSON.stringify(process.cwd())},
			stdio: ['ignore', 'ignore', 'ignore'],
			env,
		})

		console.log(child.pid)
		setInterval(() => {}, 1000)
	`

	const parent = spawn('bun', ['--eval', parentScript])
	const childPidText = await readFirstLine(parent.stdout)
	expect(childPidText.trim()).toMatch(/^\d+$/)

	return { childPid: Number(childPidText.trim()), orphanedMarker, readyMarker, parent }
}

async function killParent(parent: ChildProcessWithoutNullStreams): Promise<void> {
	parent.kill('SIGKILL')
	if (parent.exitCode !== null || parent.signalCode !== null) return
	await new Promise<void>((resolve) => parent.once('close', () => resolve()))
}

describe('orphan detection integration', () => {
	test.skipIf(CI).each([0, 40, 100, 200, 800])(
		'a child that names its parent exits when the parent is killed %i ms after the spawn',
		async (killAfterMs) => {
			const { childPid, orphanedMarker, parent } = await spawnChildThroughParent({ declareParent: true })
			try {
				await setTimeout(killAfterMs)
				await killParent(parent)

				expect(await waitForProcessExit(childPid, ORPHAN_EXIT_LIMIT_MS)).toBe(true)
				await waitForFileContent(orphanedMarker, 'orphaned', 500)
			} finally {
				await killIfRunning(childPid)
			}
		},
		ORPHAN_EXIT_LIMIT_MS + 5000,
	)

	test.skipIf(CI)(
		'a child that starts detection late still exits when its parent died before then',
		async () => {
			// Given a child that starts detection 2 s after launch, as a daemon does once its identity loads
			const { childPid, orphanedMarker, readyMarker, parent } = await spawnChildThroughParent({
				declareParent: true,
				detectionDelayMs: 2000,
			})
			try {
				await waitForFileContent(readyMarker, 'ready', 3000)

				// When the parent is killed before then
				await killParent(parent)

				// Then the child exits as soon as detection starts
				expect(await waitForProcessExit(childPid, 2000 + ORPHAN_EXIT_LIMIT_MS)).toBe(true)
				await waitForFileContent(orphanedMarker, 'orphaned', 500)
			} finally {
				await killIfRunning(childPid)
			}
		},
		2000 + ORPHAN_EXIT_LIMIT_MS + 5000,
	)

	test(
		'a child that names no parent stays alive when its parent dies',
		async () => {
			const { childPid, orphanedMarker, readyMarker, parent } = await spawnChildThroughParent({
				declareParent: false,
			})

			try {
				await waitForFileContent(readyMarker, 'ready', 3000)
				await killParent(parent)

				await setTimeout(ORPHAN_EXIT_LIMIT_MS)
				expect(await readFile(orphanedMarker, 'utf8').catch(() => '')).toBe('')
				expect(await waitForProcessExit(childPid, 100)).toBe(false)
			} finally {
				await killIfRunning(childPid)
			}
		},
		ORPHAN_EXIT_LIMIT_MS + 5000,
	)
})
