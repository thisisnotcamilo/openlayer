import { anthropic } from '@ai-sdk/anthropic'
import type { LanguageModelV3 } from '@ai-sdk/provider'

export type ModelAlias = 'sonnet' | 'haiku'

const MODELS: Record<ModelAlias, LanguageModelV3> = {
	sonnet: anthropic('claude-sonnet-5'),
	haiku: anthropic('claude-haiku-4-5'),
}

/** Resolve a logical model alias to its Anthropic model. */
export function resolveModel(alias: ModelAlias): LanguageModelV3 {
	return MODELS[alias]
}
