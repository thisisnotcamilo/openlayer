import { homedir } from 'node:os'
import { join } from 'node:path'

import type { SessionStore } from '@openlayer/auth-client'
import { fileStore } from '@openlayer/auth-client/file-store'

import type { EnvironmentName } from '../lib/macros'
import { type ApiORPCClient, createSessionApiORPCClient } from '../orpc/client'

export const SIGN_OUT_STOPS_DAEMONS =
	'Daemons launched from this login stop within about a minute. Launch them again after you sign in.'

function loginCommandForEnvironment(envName: EnvironmentName): string {
	return envName === 'prod' ? 'openlayer login' : `openlayer --${envName} login`
}

export function sessionStore(envName: EnvironmentName): SessionStore {
	const directory = process.env.OPENLAYER_HOME ?? join(homedir(), '.openlayer', 'openlayer')
	return fileStore(join(directory, `session-${envName}.json`))
}

export async function signedInApiClient(envName: EnvironmentName, apiOrigin: string): Promise<ApiORPCClient> {
	const store = sessionStore(envName)
	const login = loginCommandForEnvironment(envName)
	if ((await store.read()) === null) throw new Error(`Not logged in. Run \`${login}\` first.`)
	return createSessionApiORPCClient(
		apiOrigin,
		store,
		`You are signed out: the saved login ended or expired, so it was cleared. Run \`${login}\`, then try again.`,
	)
}
