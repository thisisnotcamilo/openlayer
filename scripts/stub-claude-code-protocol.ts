// Private to scripts/stub-claude-code: the wire shapes of the Agent SDK's CLI transport (stream-json plus the
// control protocol in both directions), pinned to @anthropic-ai/claude-agent-sdk 0.3.280. The daemon's
// stub-claude-code-contract test runs the fake through the real SDK query(), so a drift fails there first.

const ZERO_USAGE = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }

/** The session-level facts every emitted message carries. */
export interface WireSession {
	readonly sessionId: string
	readonly model: string
	readonly cwd: string
	readonly permissionMode: string
}

export interface HookMatcher {
	readonly matcher: string | undefined
	readonly hookCallbackIds: ReadonlyArray<string>
}

export type Inbound =
	| {
			readonly type: 'initialize'
			readonly requestId: string
			readonly postToolUse: ReadonlyArray<HookMatcher>
			readonly appendSystemPrompt: string
	  }
	| { readonly type: 'interrupt'; readonly requestId: string }
	| { readonly type: 'other-control-request'; readonly requestId: string }
	| {
			readonly type: 'control-response'
			readonly requestId: string
			readonly ok: boolean
			readonly body: Record<string, unknown>
	  }
	| { readonly type: 'user'; readonly text: string }
	| { readonly type: 'ignored' }

function promptText(content: unknown): string {
	if (typeof content === 'string') return content
	if (!Array.isArray(content)) return ''
	return content
		.filter((block) => block?.type === 'text')
		.map((block) => block.text)
		.join('\n')
}

export function parseInbound(line: string): Inbound {
	const message = JSON.parse(line)
	if (message.type === 'control_response') {
		const response = message.response ?? {}
		return {
			type: 'control-response',
			requestId: response.request_id,
			ok: response.subtype === 'success',
			body: response.response ?? { error: response.error },
		}
	}
	if (message.type === 'control_request') {
		const request = message.request ?? {}
		if (request.subtype === 'initialize') {
			return {
				type: 'initialize',
				requestId: message.request_id,
				postToolUse: request.hooks?.PostToolUse ?? [],
				appendSystemPrompt: request.appendSystemPrompt ?? '',
			}
		}
		if (request.subtype === 'interrupt') return { type: 'interrupt', requestId: message.request_id }
		return { type: 'other-control-request', requestId: message.request_id }
	}
	if (message.type === 'user') return { type: 'user', text: promptText(message.message?.content) }
	return { type: 'ignored' }
}

// The daemon's model catalog probe reads the models from the initialize answer.
export function initializeResponse(requestId: string) {
	return controlSuccess(requestId, {
		commands: [],
		agents: [],
		output_style: 'default',
		available_output_styles: ['default'],
		account: {},
		models: [
			{ value: 'default', resolvedModel: 'claude-stub-1', displayName: 'Default', description: 'Stub 1' },
			{ value: 'claude-stub-1', resolvedModel: 'claude-stub-1', displayName: 'Stub 1', description: 'Stub 1' },
		],
	})
}

export function controlSuccess(requestId: string, response: Record<string, unknown> = {}) {
	return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }
}

export function systemInit(session: WireSession) {
	return {
		type: 'system',
		subtype: 'init',
		session_id: session.sessionId,
		uuid: crypto.randomUUID(),
		cwd: session.cwd,
		model: session.model,
		tools: [],
		mcp_servers: [],
		permissionMode: session.permissionMode,
		slash_commands: [],
		apiKeySource: 'none',
		output_style: 'default',
		agents: [],
		skills: [],
		plugins: [],
		claude_code_version: '2.1.200',
	}
}

function streamEvent(session: WireSession, event: Record<string, unknown>) {
	return {
		type: 'stream_event',
		session_id: session.sessionId,
		uuid: crypto.randomUUID(),
		parent_tool_use_id: null,
		event,
	}
}

/** message_start, then one text block opened and filled word by word. The caller closes it with streamTextClose. */
export function streamTextOpen(session: WireSession, messageId: string, text: string) {
	const words = text.split(/(?<= )/)
	return [
		streamEvent(session, {
			type: 'message_start',
			message: {
				id: messageId,
				type: 'message',
				role: 'assistant',
				model: session.model,
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: ZERO_USAGE,
			},
		}),
		streamEvent(session, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
		...words.map((word) =>
			streamEvent(session, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: word } }),
		),
	]
}

export function streamTextClose(session: WireSession) {
	return [
		streamEvent(session, { type: 'content_block_stop', index: 0 }),
		streamEvent(session, {
			type: 'message_delta',
			delta: { stop_reason: 'end_turn', stop_sequence: null },
			usage: ZERO_USAGE,
		}),
		streamEvent(session, { type: 'message_stop' }),
	]
}

export function assistantMessage(session: WireSession, messageId: string, content: ReadonlyArray<unknown>) {
	return {
		type: 'assistant',
		session_id: session.sessionId,
		uuid: crypto.randomUUID(),
		parent_tool_use_id: null,
		message: {
			id: messageId,
			type: 'message',
			role: 'assistant',
			model: session.model,
			content,
			stop_reason: 'end_turn',
			stop_sequence: null,
			usage: ZERO_USAGE,
		},
	}
}

export function textBlock(text: string) {
	return { type: 'text', text }
}

export function toolUseBlock(toolUseId: string, name: string, input: Record<string, unknown>) {
	return { type: 'tool_use', id: toolUseId, name, input }
}

export function toolResult(session: WireSession, toolUseId: string, content: string, isError: boolean) {
	return {
		type: 'user',
		session_id: session.sessionId,
		uuid: crypto.randomUUID(),
		parent_tool_use_id: null,
		message: {
			role: 'user',
			content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: isError }],
		},
	}
}

export function canUseToolRequest(
	requestId: string,
	toolUseId: string,
	toolName: string,
	input: Record<string, unknown>,
) {
	return {
		type: 'control_request',
		request_id: requestId,
		request: {
			subtype: 'can_use_tool',
			tool_name: toolName,
			input,
			tool_use_id: toolUseId,
			permission_suggestions: [],
		},
	}
}

export function hookCallbackRequest(
	requestId: string,
	callbackId: string,
	session: WireSession,
	call: {
		readonly toolUseId: string
		readonly toolName: string
		readonly input: unknown
		readonly response: unknown
	},
) {
	return {
		type: 'control_request',
		request_id: requestId,
		request: {
			subtype: 'hook_callback',
			callback_id: callbackId,
			tool_use_id: call.toolUseId,
			input: {
				hook_event_name: 'PostToolUse',
				session_id: session.sessionId,
				transcript_path: '',
				cwd: session.cwd,
				permission_mode: session.permissionMode,
				tool_name: call.toolName,
				tool_input: call.input,
				tool_response: call.response,
				tool_use_id: call.toolUseId,
			},
		},
	}
}

export function result(
	session: WireSession,
	outcome: { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string },
) {
	return {
		type: 'result',
		subtype: outcome.ok ? 'success' : 'error_during_execution',
		session_id: session.sessionId,
		uuid: crypto.randomUUID(),
		is_error: !outcome.ok,
		duration_ms: 1,
		duration_api_ms: 0,
		num_turns: 1,
		stop_reason: outcome.ok ? 'end_turn' : null,
		...(outcome.ok ? { result: outcome.text } : { errors: [outcome.message] }),
		total_cost_usd: 0,
		usage: ZERO_USAGE,
		modelUsage: {},
		permission_denials: [],
	}
}
