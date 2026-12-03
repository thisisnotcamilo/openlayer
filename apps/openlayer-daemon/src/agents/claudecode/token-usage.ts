/**
 * Claude Agent SDK token semantics (https://platform.claude.com/docs/en/agent-sdk/cost-tracking):
 * `input_tokens` excludes cached tokens, and `cache_read_input_tokens` and
 * `cache_creation_input_tokens` are additive to it. During parallel tool calls all messages
 * with the same ID share identical usage, so count usage once per message ID.
 */

interface RawTokenUsage {
	input_tokens?: number
	output_tokens?: number
	cache_read_input_tokens?: number
	cache_creation_input_tokens?: number
}

export interface TokenUsage {
	inputTokens: number
	outputTokens: number
	contextWindowTokens: number
}

function extractRawTokens(usage: unknown): RawTokenUsage {
	if (!usage || typeof usage !== 'object') {
		return {}
	}

	const u = usage as Record<string, unknown>
	return {
		input_tokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
		output_tokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined,
		cache_read_input_tokens: typeof u.cache_read_input_tokens === 'number' ? u.cache_read_input_tokens : undefined,
		cache_creation_input_tokens:
			typeof u.cache_creation_input_tokens === 'number' ? u.cache_creation_input_tokens : undefined,
	}
}

function calculateTokenUsage(raw: RawTokenUsage): TokenUsage | null {
	if (raw.input_tokens === undefined || raw.output_tokens === undefined) {
		return null
	}

	const uncachedInput = raw.input_tokens
	const cachedInput = raw.cache_read_input_tokens ?? 0
	const cacheCreation = raw.cache_creation_input_tokens ?? 0
	// cache_creation_input_tokens are tokens being written TO cache - they ARE in the context window
	const totalInput = uncachedInput + cachedInput + cacheCreation
	const output = raw.output_tokens

	return {
		inputTokens: totalInput,
		outputTokens: output,
		contextWindowTokens: totalInput + output,
	}
}

/**
 * Does not deduplicate parallel tool use messages that share an inner message id. Mark an id
 * as counted only after its usage is attached to a created event (see processClaudeEvents):
 * marking at extraction drops the turn's tokens whenever the first sibling persists no
 * token-carrying event.
 */
export function getTokenUsageFromMessage(message: unknown): TokenUsage | null {
	if (!message || typeof message !== 'object') {
		return null
	}

	const msg = message as Record<string, unknown>
	const innerMessage = msg.message as Record<string, unknown> | undefined
	const usage = innerMessage?.usage ?? msg.usage

	if (!usage) {
		return null
	}

	const raw = extractRawTokens(usage)
	return calculateTokenUsage(raw)
}

/**
 * During parallel tool use the SDK emits multiple assistant messages whose nested API message
 * shares the same `id` (with identical usage), so this id is the deduplication key.
 */
export function getMessageIdFromMessage(message: unknown): string | undefined {
	if (!message || typeof message !== 'object') {
		return undefined
	}

	const msg = message as Record<string, unknown>
	const innerMessage = msg.message as Record<string, unknown> | undefined
	const id = innerMessage?.id
	return typeof id === 'string' ? id : undefined
}
