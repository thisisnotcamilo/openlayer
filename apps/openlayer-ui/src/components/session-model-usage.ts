import type { SessionModelUsage } from '@openlayer/schemas/effect/model-usage'

export interface NormalizedTokenUsage {
	totalTokens: number
	totalInput: number
	uncachedInput: number
	cacheRead: number
	cacheWrite: number
	output: number
}

export interface NormalizedSessionUsage {
	totals: NormalizedTokenUsage
	byModel: Record<string, NormalizedTokenUsage>
}

const EMPTY_USAGE: NormalizedTokenUsage = {
	totalTokens: 0,
	totalInput: 0,
	uncachedInput: 0,
	cacheRead: 0,
	cacheWrite: 0,
	output: 0,
}

function normalizeTokenCount(value: number | undefined): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
}

/**
 * Every producer stores cache-EXCLUSIVE `input_tokens`, so the cache counters are additive.
 * Rows written by daemons that predate write-site normalization store cache-INCLUSIVE input and
 * render up to ~2x high; only a backfill (input - cache_read - cache_creation) fixes them.
 */
export function normalizeSessionModelUsage(modelUsage: SessionModelUsage): NormalizedSessionUsage {
	const byModel = Object.fromEntries(
		Object.entries(modelUsage).map(([model, usage]) => {
			const input = normalizeTokenCount(usage.input_tokens)
			const output = normalizeTokenCount(usage.output_tokens)
			const cacheRead = normalizeTokenCount(usage.cache_read_input_tokens)
			const cacheWrite = normalizeTokenCount(usage.cache_creation_input_tokens)
			const totalInput = input + cacheRead + cacheWrite
			const uncachedInput = input

			return [
				model,
				{
					totalTokens: totalInput + output,
					totalInput,
					uncachedInput,
					cacheRead,
					cacheWrite,
					output,
				},
			]
		}),
	)

	const totals = Object.values(byModel).reduce<NormalizedTokenUsage>(
		(total, usage) => ({
			totalTokens: total.totalTokens + usage.totalTokens,
			totalInput: total.totalInput + usage.totalInput,
			uncachedInput: total.uncachedInput + usage.uncachedInput,
			cacheRead: total.cacheRead + usage.cacheRead,
			cacheWrite: total.cacheWrite + usage.cacheWrite,
			output: total.output + usage.output,
		}),
		EMPTY_USAGE,
	)

	return { totals, byModel }
}
