import { deviceLogin, type LoginFailure } from '@openlayer/auth-client'

import { sessionStore } from '../auth'
import type { EnvironmentConfig, EnvironmentName } from '../lib/macros'

const LOGIN_FAILURE_MESSAGES: Record<LoginFailure, string> = {
	no_account: 'this account has no openlayer user. Ask an admin of this instance for a setup link.',
	user_disabled: 'this account is disabled. Ask an admin of this instance.',
	access_denied: 'the sign-in was denied in the browser.',
	expired: 'the code expired before it was approved.',
	invalid_grant: 'the sign-in was refused.',
	state_mismatch: 'the sign-in was refused.',
	not_a_member: "this account is not a member of this server's team. Ask an admin of this instance to invite you.",
}

export async function loginCommand(envName: EnvironmentName, envConfig: EnvironmentConfig): Promise<number> {
	try {
		const config = { apiUrl: envConfig.apiOrigin }
		const store = sessionStore(envName)
		const login = await deviceLogin(config, {
			client: 'cli',
			store,
			display: ({ verificationUriComplete, userCode }) => {
				console.log()
				console.log('  Open this URL to sign in:')
				console.log()
				console.log(`    ${verificationUriComplete}`)
				console.log()
				console.log(`  Check that the page shows the code ${userCode}.`)
				console.log()
				console.log('  Waiting for approval...')
			},
		})
		if (!login.ok) {
			console.error(`Login failed: ${LOGIN_FAILURE_MESSAGES[login.reason]}`)
			return 1
		}
		console.log(`  Authenticated as ${login.me.user.email}`)
		console.log('  Login successful.')
		return 0
	} catch (error) {
		console.error(`Login failed: ${error instanceof Error ? error.message : String(error)}`)
		return 1
	}
}
