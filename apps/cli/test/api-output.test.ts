import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const cliEntry = join(import.meta.dirname, '../src/index.ts')
const cleanups: Array<() => void> = []

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup()
})

const serveJson = async (body: unknown, status = 200, onRequest: (request: string) => void = () => {}) => {
	const server = createServer(async (request, response) => {
		let payload = request.url ?? ''
		for await (const chunk of request) payload += chunk
		onRequest(decodeURIComponent(payload))
		response.statusCode = status
		response.setHeader('content-type', 'application/json')
		response.end(JSON.stringify(body))
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	cleanups.push(() => server.close())
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const signedInHome = () => {
	const home = mkdtempSync(join(tmpdir(), 'openlayer-cli-api-output-'))
	cleanups.push(() => rmSync(home, { recursive: true, force: true }))
	mkdirSync(join(home, '.openlayer/openlayer'), { recursive: true })
	writeFileSync(join(home, '.openlayer/openlayer/session-local.json'), JSON.stringify({ session: 'ols_test' }))
	return home
}

const runThroughShell = (script: string, args: ReadonlyArray<string>, env: Record<string, string>) =>
	new Promise<{ stdout: string; stderr: string; exitCode: number | null }>((resolve, reject) => {
		const child = spawn('sh', ['-c', script, ...args], { env: { ...process.env, ...env } })
		let stdout = ''
		let stderr = ''
		child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk))
		child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
		child.on('error', reject)
		child.on('close', (exitCode) => resolve({ stdout, stderr, exitCode }))
	})

describe('api command output', () => {
	// Given an API response far larger than a pipe's 64 KiB buffer, when the CLI prints it into a pipe
	// whose reader waits a second before reading, then the reader still gets the whole response.
	it('delivers a large response through a slow pipe', async () => {
		const response = { content: 'a'.repeat(200_000), contentHash: 'hash' }
		const apiOrigin = await serveJson(response)

		const { stdout } = await runThroughShell(
			'bun "$0" --local api artifacts get --task-id 01a0671d-0f37-70a5-a449-486d8f29d535 --file-name notes.md | (sleep 1; cat)',
			[cliEntry],
			{ HOME: signedInHome(), OPENLAYER_API_ORIGIN: apiOrigin },
		)

		expect(stdout.length).toBeGreaterThan(200_000)
		expect(JSON.parse(stdout)).toEqual(response)
	}, 30_000)

	// Given a task id that is not a UUID, when the CLI validates the input,
	// then it prints the validation message first, with no source excerpt, and exits 1.
	it('reports invalid input as a plain message and exits 1', async () => {
		const { stdout, stderr, exitCode } = await runThroughShell(
			'bun "$0" --local api artifacts get --task-id not-a-uuid --file-name notes.md',
			[cliEntry],
			{ HOME: signedInHome(), OPENLAYER_API_ORIGIN: 'http://127.0.0.1:1' },
		)

		expect(exitCode).toBe(1)
		expect(stdout).toBe('')
		expect(stderr.split('\n')[0]).toContain('Invalid UUID')
		expect(stderr).toContain('Usage: openlayer api artifacts get')
	}, 30_000)

	// Given an API that answers 404, when the CLI calls it,
	// then it prints the error message alone and exits 1.
	it('reports an API error as a plain message and exits 1', async () => {
		const apiOrigin = await serveJson({}, 404)

		const { stdout, stderr, exitCode } = await runThroughShell(
			'bun "$0" --local api artifacts get --task-id 01a0671d-0f37-70a5-a449-486d8f29d535 --file-name notes.md',
			[cliEntry],
			{ HOME: signedInHome(), OPENLAYER_API_ORIGIN: apiOrigin },
		)

		expect(exitCode).toBe(1)
		expect(stdout).toBe('')
		expect(stderr.trim()).toBe('Not Found')
	}, 30_000)

	// Given the --task-id shortcut on a sync read, when the CLI calls the API,
	// then the request carries the matching where filter.
	it('turns --task-id into a where filter on sync v2 sessions', async () => {
		const requests: string[] = []
		const apiOrigin = await serveJson({ rows: [] }, 200, (request) => requests.push(request))

		const { stderr, exitCode } = await runThroughShell(
			'bun "$0" --local api sync v2 sessions --task-id 01a0671d-0f37-70a5-a449-486d8f29d535 --limit 10',
			[cliEntry],
			{ HOME: signedInHome(), OPENLAYER_API_ORIGIN: apiOrigin },
		)

		expect(stderr).toBe('')
		expect(exitCode).toBe(0)
		expect(requests).toHaveLength(1)
		expect(requests[0]).toContain('"field":["task_id"]')
		expect(requests[0]).toContain('"value":"01a0671d-0f37-70a5-a449-486d8f29d535"')
	}, 30_000)

	// Given a sync read of every conversation event with no scope, when the CLI prepares the call,
	// then it refuses before reaching the API and names the filters that scope the read.
	it('requires a scope filter on sync v2 conversation events', async () => {
		const { stdout, stderr, exitCode } = await runThroughShell(
			'bun "$0" --local api sync v2 conversation-events',
			[cliEntry],
			{ HOME: signedInHome(), OPENLAYER_API_ORIGIN: 'http://127.0.0.1:1' },
		)

		expect(exitCode).toBe(1)
		expect(stdout).toBe('')
		expect(stderr.trim()).toBe(
			'sync conversationEvents requires a --where filter on one of: session_id, task_id, id',
		)
	}, 30_000)
})
