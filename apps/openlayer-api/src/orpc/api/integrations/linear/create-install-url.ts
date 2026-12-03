import { IntegrationNotConfiguredError } from '../../../../lib/oauth-client-credentials'
import { logger } from '../../../../logger'
import { apiBaseForOrganizationAdmin } from '../../../base'

export const createLinearInstallUrlProcedure = apiBaseForOrganizationAdmin.integrations.linear.createInstallUrl.handler(
	async ({ input, context, errors }) => {
		const {
			auth,
			services: { linear },
		} = context
		try {
			return await linear.createInstallUrl({
				requestedByUserId: auth.userId,
				client: input.client,
			})
		} catch (error) {
			if (error instanceof IntegrationNotConfiguredError) throw errors.SERVICE_UNAVAILABLE()
			logger.error(error, 'Failed to create Linear install URL')
			throw errors.INTERNAL_SERVER_ERROR()
		}
	},
)
