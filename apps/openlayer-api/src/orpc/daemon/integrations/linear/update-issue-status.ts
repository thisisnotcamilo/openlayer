import { daemonRunsLinearIssueTask } from '@openlayer/db/authz'

import { logger } from '../../../../logger'
import { daemonBase } from '../../../base'

export const updateLinearIssueStatusProcedure = daemonBase.integrations.linear.updateIssueStatus.handler(
	async ({ input, context, errors }) => {
		const { linear, db } = context.services
		if (!(await daemonRunsLinearIssueTask(db, input.issueId, context.auth))) throw errors.NOT_FOUND()
		try {
			return await linear.updateIssueStatus(input.issueId, input.statusName)
		} catch (error) {
			logger.error(error, 'Failed to update Linear issue status')
			throw errors.LINEAR_STATUS_FAILED({
				data: { message: error instanceof Error ? error.message : 'Failed to update Linear issue status' },
			})
		}
	},
)
