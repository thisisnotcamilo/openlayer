import type { ModelTokenUsage } from '@humanlayer/agentlayer-core'

/**
 * Storage (`session_usage_events.tokens`, Anthropic convention) counts `input_tokens` without
 * cached tokens. AgentLayer's `inputTokens` includes them (the OpenAI convention, which the codex
 * wire format and Vercel's `@ai-sdk/anthropic` adapter also use). A direct copy would store every
 * cached token twice. Cost needs no correction: AgentLayer already subtracts before it prices a run.
 */

export type AgentLayerModelTokenUsage = Pick<
	ModelTokenUsage,
	'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'noCacheInputTokens'
> &
	Partial<Pick<ModelTokenUsage, 'reasoningTokens'>>

export interface ConventionalTokenMap {
	readonly input_tokens: number
	readonly output_tokens: number
	readonly cache_read_input_tokens: number
	readonly cache_creation_input_tokens: number
}

export type UsageEventTokenMap = {
	input_tokens: number
	output_tokens: number
	cache_read_input_tokens: number
	cache_creation_input_tokens: number
	reasoning_tokens?: number
	raw_input_tokens_total?: number
	raw_cache_read_tokens?: number
	raw_cache_write_tokens?: number
}

/**
 * Without this, one bad counter (negative, fractional, NaN, or Infinity) fails validation for
 * the whole batched report, and the run loses all of its usage data.
 */
const int = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0)

/**
 * Splits the prompt into the three stored counters.
 *
 * If the provider reported `noCacheInputTokens`, that value wins, and the
 * cache counters are cut down to fit inside the prompt total. The value
 * is trusted without checks because the daemon only reads `snapshot()`
 * output, and AgentLayer's trust rule already cleared bad values there.
 * Raw accumulator values must not enter here: their price would differ
 * from the price AgentLayer charged.
 *
 * Otherwise the uncached count is the prompt total minus the cache
 * counters. The cache counters are clamped first, in AgentLayer's order,
 * so the three stored counters always sum to the prompt total. Without
 * that clamp, a provider whose cache counters exceed the prompt could
 * store more cache tokens than the prompt contained.
 */
const clampedParts = (
	usage: AgentLayerModelTokenUsage,
): { uncached: number; cacheRead: number; cacheWrite: number } => {
	const total = int(usage.inputTokens)
	if (usage.noCacheInputTokens !== undefined) {
		const uncached = Math.min(int(usage.noCacheInputTokens), total)
		const cacheRead = Math.min(int(usage.cacheReadTokens), total - uncached)
		const cacheWrite = Math.min(int(usage.cacheWriteTokens), total - uncached - cacheRead)
		return { uncached, cacheRead, cacheWrite }
	}
	const cacheRead = Math.min(int(usage.cacheReadTokens), total)
	const cacheWrite = Math.min(int(usage.cacheWriteTokens), total - cacheRead)
	return { uncached: total - cacheRead - cacheWrite, cacheRead, cacheWrite }
}

export const toConventionalTokenMap = (usage: AgentLayerModelTokenUsage): ConventionalTokenMap => {
	const { uncached, cacheRead, cacheWrite } = clampedParts(usage)
	return {
		input_tokens: uncached,
		output_tokens: int(usage.outputTokens),
		cache_read_input_tokens: cacheRead,
		cache_creation_input_tokens: cacheWrite,
	}
}

export const RAW_TOTAL_KEY = 'raw_input_tokens_total'

/**
 * The raw counters ride along only when the conversion lost information, so a normal row stays
 * byte-identical to the historical format. The `sessions.model_usage` snapshot never gets these
 * extras: its contract is a closed four-key object, and zod strips unknown keys.
 */

export const toUsageEventTokenMap = (usage: AgentLayerModelTokenUsage): UsageEventTokenMap => {
	const tokens = toConventionalTokenMap(usage)
	const rawTotal = int(usage.inputTokens)
	const rawRead = int(usage.cacheReadTokens)
	const rawWrite = int(usage.cacheWriteTokens)
	const reasoning = int(usage.reasoningTokens ?? 0)
	const lossy =
		tokens.cache_read_input_tokens !== rawRead ||
		tokens.cache_creation_input_tokens !== rawWrite ||
		tokens.input_tokens + tokens.cache_read_input_tokens + tokens.cache_creation_input_tokens !== rawTotal
	const result: UsageEventTokenMap = {
		...tokens,
	}
	if (reasoning > 0) result.reasoning_tokens = reasoning
	if (lossy) {
		result[RAW_TOTAL_KEY] = rawTotal
		result.raw_cache_read_tokens = rawRead
		result.raw_cache_write_tokens = rawWrite
	}
	return result
}
