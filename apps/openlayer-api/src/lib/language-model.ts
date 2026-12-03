import { anthropic } from '@ai-sdk/anthropic'
import type { LanguageModelV3 } from '@ai-sdk/provider'

type OpenlayerModelAlias = 'haiku' | 'sonnet'

const MODELS: Record<OpenlayerModelAlias, LanguageModelV3> = {
	haiku: anthropic('claude-haiku-4-5'),
	sonnet: anthropic('claude-sonnet-5'),
}

// The deploy env file ships `ANTHROPIC_API_KEY=`, so an empty key counts as unset.
export function anthropicKeyConfigured(): boolean {
	return Boolean(process.env.ANTHROPIC_API_KEY?.trim())
}

export function createOpenlayerLanguageModel(alias: OpenlayerModelAlias): LanguageModelV3 | null {
	return anthropicKeyConfigured() ? MODELS[alias] : null
}
