import { researchDocumentation } from '@openlayer/ai/doc-researcher'

import { createOpenlayerLanguageModel } from '../../../lib/language-model'
import { logger } from '../../../logger'
import { daemonBase } from '../../base'

export const researchProcedure = daemonBase.agents.research.handler(async ({ input, context, errors }) => {
	const { question, packageName, language } = input
	const { userId } = context.auth
	const model = createOpenlayerLanguageModel('sonnet')
	if (!model) {
		return { success: false, response: 'Documentation research is off: this instance has no ANTHROPIC_API_KEY.' }
	}

	try {
		logger.info({ packageName, question, userId }, 'Starting documentation research')

		const result = await researchDocumentation({ question, packageName, language }, { model })

		logger.info({ packageName, resultType: result.type }, 'Documentation research completed')

		return {
			success: result.type === 'answer',
			response: result.type === 'answer' ? result.content : result.message,
		}
	} catch (error) {
		logger.error({ error, packageName }, 'Documentation research failed')
		throw errors.INTERNAL_SERVER_ERROR()
	}
})
