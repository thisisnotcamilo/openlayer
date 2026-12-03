import { logger } from '../../../../logger'
import { apiBaseForOrganizationAdmin } from '../../../base'

export const disconnectLinearProcedure = apiBaseForOrganizationAdmin.integrations.linear.disconnect.handler(
	async ({ context, errors }) => {
		const {
			services: { linear },
		} = context
		try {
			return await linear.disconnect()
		} catch (error) {
			logger.error(error, 'Failed to disconnect Linear integration')
			throw errors.INTERNAL_SERVER_ERROR()
		}
	},
)
