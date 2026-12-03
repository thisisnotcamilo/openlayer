// Contract between scripts/stub-claude-code and the Agent SDK the daemon ships: each scenario runs through the
// real query() with the fake as pathToClaudeCodeExecutable. It needs no services and runs first in test:e2e, so
// an SDK bump that changes the wire fails here in seconds instead of as a browser timeout.

import { access, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
	type CanUseTool,
	type HookCallback,
	type PermissionMode,
	query,
	type SDKMessage,
	type SDKResultMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { agentPrompt } from '../../../../scripts/stub-claude-code-scenarios'

const stubPath = resolve(import.meta.dirname, '../../../../scripts/stub-claude-code')
const token = 'contract-token'

interface ScenarioRun {
	readonly messages: ReadonlyArray<SDKMessage>
	readonly permissionRequests: ReadonlyArray<{ readonly toolName: string; readonly filePath: unknown }>
	readonly postToolUseCalls: ReadonlyArray<{ readonly toolName: string; readonly filePath: unknown }>
	readonly streamedText: string
	readonly assistantTexts: ReadonlyArray<string>
	readonly result: SDKResultMessage | undefined
	readonly error: unknown
}

let cwd: string
let artifactDirectory: string

beforeEach(async () => {
	cwd = await realpath(await mkdtemp(join(tmpdir(), 'stub-claude-code-contract-')))
	artifactDirectory = join(cwd, '.openlayer', 'tasks', 'contract-task')
})

afterEach(async () => {
	await rm(cwd, { recursive: true, force: true })
})

async function runScenario(
	prompt: string,
	options: { readonly decide?: 'allow' | 'deny'; readonly permissionMode?: PermissionMode } = {},
): Promise<ScenarioRun> {
	const permissionRequests: Array<{ toolName: string; filePath: unknown }> = []
	const postToolUseCalls: Array<{ toolName: string; filePath: unknown }> = []
	const canUseTool: CanUseTool = async (toolName, input) => {
		permissionRequests.push({ toolName, filePath: input.file_path })
		return options.decide === 'deny'
			? { behavior: 'deny', message: 'denied in the contract test' }
			: { behavior: 'allow', updatedInput: input }
	}
	const postToolUse: HookCallback = async (input) => {
		if (input.hook_event_name === 'PostToolUse') {
			postToolUseCalls.push({
				toolName: input.tool_name,
				filePath: (input.tool_input as { file_path?: unknown }).file_path,
			})
		}
		return { continue: true }
	}
	const messages: SDKMessage[] = []
	let error: unknown
	try {
		for await (const message of query({
			prompt,
			options: {
				pathToClaudeCodeExecutable: stubPath,
				cwd,
				env: { ...process.env },
				includePartialMessages: true,
				permissionMode: options.permissionMode ?? 'default',
				allowDangerouslySkipPermissions: true,
				systemPrompt: {
					type: 'preset',
					preset: 'claude_code',
					append: `Task slug: contract-task\nYour task artifacts directory is: ${artifactDirectory}\n`,
				},
				canUseTool,
				hooks: {
					PostToolUse: [
						{ matcher: 'Write|Edit|MultiEdit|Bash', hooks: [postToolUse] },
						{ matcher: 'Read', hooks: [postToolUse] },
					],
				},
			},
		})) {
			messages.push(message)
		}
	} catch (caught) {
		error = caught
	}
	const streamedText = messages
		.flatMap((message) =>
			message.type === 'stream_event' &&
			message.event.type === 'content_block_delta' &&
			message.event.delta.type === 'text_delta'
				? [message.event.delta.text]
				: [],
		)
		.join('')
	const assistantTexts = messages.flatMap((message) =>
		message.type === 'assistant'
			? message.message.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))
			: [],
	)
	const result = messages.find((message): message is SDKResultMessage => message.type === 'result')
	return { messages, permissionRequests, postToolUseCalls, streamedText, assistantTexts, result, error }
}

const exists = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	)

describe('stub-claude-code speaks the SDK protocol', () => {
	it('approve-write: can_use_tool reaches canUseTool, the allowed write lands in cwd, and the Write PostToolUse hook runs', async () => {
		const run = await runScenario(agentPrompt('approve-write', token), { decide: 'allow' })

		expect(run.error).toBeUndefined()
		// The real CLI asks for the artifact write too; the daemon's whitelist is what allows it without a person.
		expect(run.permissionRequests).toEqual([
			{ toolName: 'Write', filePath: join(cwd, `hello-${token}.txt`) },
			{ toolName: 'Write', filePath: join(artifactDirectory, `notes-${token}.md`) },
		])
		expect(await readFile(join(cwd, `hello-${token}.txt`), 'utf8')).toBe(`hello ${token}\n`)
		expect(run.postToolUseCalls).toContainEqual({ toolName: 'Write', filePath: join(cwd, `hello-${token}.txt`) })
		expect(run.streamedText).toContain(`I will write hello-${token}.txt`)
		expect(run.assistantTexts).toEqual([`I will write hello-${token}.txt`, `Wrote hello-${token}.txt`])
		expect(run.result).toMatchObject({ subtype: 'success', is_error: false })
	})

	it('approve-write: a denied write leaves no file and ends the turn with a successful result', async () => {
		const run = await runScenario(agentPrompt('approve-write', token), { decide: 'deny' })

		expect(await exists(join(cwd, `hello-${token}.txt`))).toBe(false)
		expect(run.postToolUseCalls).not.toContainEqual(
			expect.objectContaining({ filePath: join(cwd, `hello-${token}.txt`) }),
		)
		expect(run.result).toMatchObject({ subtype: 'success', is_error: false })
	})

	it('approve-write: the artifact write targets the artifacts directory named in the appended system prompt', async () => {
		const run = await runScenario(agentPrompt('approve-write', token), { decide: 'allow' })

		const artifactPath = join(artifactDirectory, `notes-${token}.md`)
		expect(await readFile(artifactPath, 'utf8')).toBe(`# notes ${token}\n`)
		expect(run.postToolUseCalls).toContainEqual({ toolName: 'Write', filePath: artifactPath })
	})

	it('approve-write: under acceptEdits the write needs no permission request', async () => {
		const run = await runScenario(agentPrompt('approve-write', token), { permissionMode: 'acceptEdits' })

		expect(run.permissionRequests).toEqual([])
		expect(await readFile(join(cwd, `hello-${token}.txt`), 'utf8')).toBe(`hello ${token}\n`)
	})

	it('fail-mid-turn: the assistant text arrives, then a result with is_error true', async () => {
		const run = await runScenario(agentPrompt('fail-mid-turn', token))

		expect(run.assistantTexts).toEqual([`Starting on ${token}`])
		expect(run.result).toMatchObject({ subtype: 'error_during_execution', is_error: true })
	})

	it('crash-mid-turn: the assistant text arrives, then the SDK iterator rejects', async () => {
		const run = await runScenario(agentPrompt('crash-mid-turn', token))

		expect(run.assistantTexts).toEqual([`Starting on ${token}`])
		expect(run.result).toBeUndefined()
		expect(run.error).toBeInstanceOf(Error)
	})

	it('a prompt with no marker still gets "stub reply: <prompt>"', async () => {
		const run = await runScenario('hello there')

		expect(run.assistantTexts).toEqual(['stub reply: hello there'])
		expect(run.result).toMatchObject({ subtype: 'success', result: 'stub reply: hello there' })
	})
})
