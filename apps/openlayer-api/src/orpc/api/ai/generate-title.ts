import { generateTaskSummary } from '@openlayer/ai/generate-task-summary'

import { createOpenlayerLanguageModel } from '../../../lib/language-model'
import { titleFromPrompt } from '../../../lib/prompt-title'
import { logger } from '../../../logger'
import { apiBase } from '../../base'

export const generateTitleProcedure = apiBase.ai.generateTitle.handler(async ({ input, errors }) => {
	const model = createOpenlayerLanguageModel('haiku')
	if (!model) return { title: titleFromPrompt(input.text) || 'Untitled task' }
	try {
		const title = await generateTaskSummary(input.text, { model })
		return { title }
	} catch (error) {
		logger.error(error)
		throw errors.INTERNAL_SERVER_ERROR()
	}
})
