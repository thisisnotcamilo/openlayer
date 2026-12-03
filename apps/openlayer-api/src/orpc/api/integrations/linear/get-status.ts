import { logger } from '../../../../logger'
import { apiBase } from '../../../base'

export const getLinearStatusProcedure = apiBase.integrations.linear.getStatus.handler(async ({ context, errors }) => {
	const {
		services: { linear },
	} = context
	try {
		return await linear.getIntegrationStatus()
	} catch (error) {
		logger.error(error, 'Failed to get Linear integration status')
		throw errors.INTERNAL_SERVER_ERROR()
	}
})
