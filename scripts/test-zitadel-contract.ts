#!/usr/bin/env bun
// Provisions the test-services Zitadel as a deployment does, then runs packages/identity's contract test against it.
import { $ } from 'bun'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
	getExternalTestServicesComposeArgs,
	getExternalTestServicesComposeEnv,
} from '../packages/test-fixtures/src/external-test-services'

const ISSUER = 'https://auth.test.localhost'
const PROVISIONING_DEADLINE_MS = 90_000

const composeEnv = getExternalTestServicesComposeEnv()
const compose = (...args: string[]) => $`${getExternalTestServicesComposeArgs(args)}`.env(composeEnv).quiet()

// Holds two access tokens and a client secret; mkdtemp creates it with mode 0700.
const secrets = await mkdtemp(join(tmpdir(), 'openlayer-zitadel-contract-'))
try {
	const internalUrl = `http://${(await compose('port', 'zitadel', '8080').text()).trim()}`
	const provisioningFile = join(secrets, 'provisioning.json')
	const provision = async () => {
		const copied = await compose('cp', 'zitadel:/zitadel/bootstrap/.', secrets).nothrow()
		if (copied.exitCode !== 0) return copied
		return $`bun ${join(import.meta.dirname, 'provision-zitadel.ts')}`
			.env({
				...process.env,
				ZITADEL_ISSUER: ISSUER,
				ZITADEL_INTERNAL_URL: internalUrl,
				ZITADEL_PROVISIONER_PAT_FILE: join(secrets, 'provisioner.pat'),
				ZITADEL_PROVISIONING_FILE: provisioningFile,
				OPENLAYER_APP_ORIGIN: 'https://app.test.localhost',
			})
			.quiet()
			.nothrow()
	}

	// Zitadel reports ready about a second before its API accepts the first call, and provisioning is idempotent.
	const startedAt = performance.now()
	let result = await provision()
	while (result.exitCode !== 0) {
		if (performance.now() - startedAt > PROVISIONING_DEADLINE_MS) {
			throw new Error(`Zitadel could not be provisioned: ${result.stderr.toString()}`)
		}
		await Bun.sleep(500)
		result = await provision()
	}
	console.log(`[test-services] zitadel provisioned after ${((performance.now() - startedAt) / 1000).toFixed(1)}s`)

	await $`bun vitest run --root packages/identity zitadel.contract`.env({
		...process.env,
		ZITADEL_CONTRACT_URL: ISSUER,
		ZITADEL_CONTRACT_INTERNAL_URL: internalUrl,
		ZITADEL_CONTRACT_PROVISIONING_FILE: provisioningFile,
		ZITADEL_CONTRACT_LOGIN_CLIENT_PAT_FILE: join(secrets, 'login-client.pat'),
	})
} finally {
	await rm(secrets, { recursive: true, force: true })
}
