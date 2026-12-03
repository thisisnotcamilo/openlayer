import { anthropic } from '@ai-sdk/anthropic'
import type { LanguageModelV3 } from '@ai-sdk/provider'

export interface MatrixEntry {
	label: string
	model: LanguageModelV3
}

export interface MatrixSpec {
	anthropic: { label: string; modelId: string }
}

export function buildMatrix(spec: MatrixSpec): ReadonlyArray<MatrixEntry> {
	if (!process.env.ANTHROPIC_API_KEY) return []
	return [{ label: spec.anthropic.label, model: anthropic(spec.anthropic.modelId) as LanguageModelV3 }]
}
