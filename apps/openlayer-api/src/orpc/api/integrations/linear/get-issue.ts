import { LinearIssueUnavailableError } from '../../../../lib/linear-service'
import { logger } from '../../../../logger'
import { apiBase } from '../../../base'

const unavailableIssueData = (issueId: string) => ({
	message: `Couldn't load Linear ticket ${issueId.toUpperCase()}. It may not exist, or the Linear integration may not have access to its team/subteam.`,
	resolutionHint: { text: 'Check your Linear integration', anchorText: 'settings' },
})

export const getLinearIssueProcedure = apiBase.integrations.linear.getIssue.handler(
	async ({ input, context, errors }) => {
		const {
			services: { linear },
		} = context
		try {
			return await linear.getIssue(input.issueId)
		} catch (error) {
			logger.error(error, 'Failed to get Linear issue')
			if (error instanceof LinearIssueUnavailableError) {
				throw errors.NOT_FOUND({ data: unavailableIssueData(error.issueId) })
			}
			throw errors.INTERNAL_SERVER_ERROR()
		}
	},
)
