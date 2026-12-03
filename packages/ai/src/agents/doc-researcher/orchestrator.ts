/**
 * Documentation Research Orchestrator
 * Answers from the model's own knowledge of the library, or asks for clarification.
 */

import type { LanguageModelV3 } from '@ai-sdk/provider'
import { generateText, Output } from 'ai'
import z from 'zod/v4'

import { resolveModel } from '../../providers'
import type { DocumentationResearchResult, ResearchDocumentationInput } from './types'

const SYSTEM_PROMPT = `You are a documentation research assistant that helps developers find accurate information about programming libraries and packages.

Answer from your knowledge of the specified package. Your job is to:
1. Decide whether you know the package well enough to answer the question accurately
2. Synthesize a clear, helpful response

CRITICAL RULES:
- If the question is ambiguous, the package could be one of several libraries, or the answer depends on a version you cannot pin down, ask for clarification
- When answering, provide clear explanations with code examples when relevant

Decision criteria:
- You clearly know the library AND can answer the question → canAnswer: true, provide comprehensive answer
- The question is ambiguous, or you are unsure about the library or version → canAnswer: false, ask clarifying question`

const DocumentationResearchOutputSchema = z.object({
	canAnswer: z
		.boolean()
		.describe(
			'True if you know enough to confidently answer the question for the specified package. ' +
				'False if the question is ambiguous, the library is uncertain, or you cannot answer.',
		),
	response: z
		.string()
		.describe(
			'If canAnswer is true: A comprehensive markdown response with explanation and code snippets. ' +
				'If canAnswer is false: A helpful message asking the user for clarification ' +
				'(e.g., which specific library version, more context about the use case, more precise question).',
		),
})

/**
 * Research documentation for a library to answer a developer question.
 * Returns either a confident answer or a request for clarification.
 */
export async function researchDocumentation(
	input: ResearchDocumentationInput,
	{ model = resolveModel('sonnet') }: { model?: LanguageModelV3 } = {},
): Promise<DocumentationResearchResult> {
	const { question, packageName, language } = input

	const prompt = `Package: ${packageName}
Language: ${language}
Question: ${question}`

	const { output } = await generateText({
		model,
		maxRetries: 0,
		system: SYSTEM_PROMPT,
		prompt,
		output: Output.object({ schema: DocumentationResearchOutputSchema }),
	})

	if (output.canAnswer) {
		return { type: 'answer', content: output.response }
	} else {
		return { type: 'need_more_info', message: output.response }
	}
}
