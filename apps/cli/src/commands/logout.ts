import { signOut } from '@openlayer/auth-client'

import { SIGN_OUT_STOPS_DAEMONS, sessionStore } from '../auth'
import type { EnvironmentConfig, EnvironmentName } from '../lib/macros'

export async function logoutCommand(envName: EnvironmentName, envConfig: EnvironmentConfig): Promise<number> {
	const store = sessionStore(envName)
	if ((await store.read()) === null) {
		console.log(`Not logged in to ${envName}.`)
		return 0
	}
	try {
		await signOut({ apiUrl: envConfig.apiOrigin }, { store, postLogoutRedirectUri: null })
	} catch (error) {
		console.error(
			`Logout failed: the API did not end the session (${error instanceof Error ? error.message : String(error)}). The saved login is kept, so you can run logout again once the API answers. Deleting it now would leave the session and the daemons launched from it running.`,
		)
		return 1
	}
	console.log(`Logged out of ${envName}. The session is ended and the saved login cleared.`)
	console.log(SIGN_OUT_STOPS_DAEMONS)
	return 0
}
