/**
 * Types for the doc-researcher agent.
 * All types specific to this agent live here to avoid cross-pollination.
 */

export type DocumentationResearchResult =
	| { type: 'answer'; content: string }
	| { type: 'need_more_info'; message: string }

export interface ResearchDocumentationInput {
	question: string
	packageName: string
	language: string
}
