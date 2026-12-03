import { daemonRunsLinearIssueTask } from '@openlayer/db/authz'

import { logger } from '../../../../logger'
import { daemonBase } from '../../../base'

export const createLinearAttachmentProcedure = daemonBase.integrations.linear.createAttachment.handler(
	async ({ input, context, errors }) => {
		const { linear, db } = context.services
		if (!(await daemonRunsLinearIssueTask(db, input.issueId, context.auth))) throw errors.NOT_FOUND()
		try {
			return await linear.createAttachment(input.issueId, input.url, input.title)
		} catch (error) {
			logger.error(error, 'Failed to create Linear attachment')
			throw errors.LINEAR_ATTACHMENT_FAILED({
				data: { message: error instanceof Error ? error.message : 'Failed to create Linear attachment' },
			})
		}
	},
)
