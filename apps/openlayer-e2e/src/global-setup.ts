// Runs once per `playwright test`. Signs every actor of every worker slot in through Zitadel and writes the storage
// states the tests reuse. Nothing here runs in a traced context, so no credential reaches a report.

import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { chromium, type FullConfig } from '@playwright/test'

import { type ActorRole, provisionActor } from './actor-accounts'
import { type ActorManifest, actorEmail, authDirectory, manifestPath, ROLES } from './actor-manifest'
import { connectStackDatabase } from './stack-database'
import { assertStackHealthy, readStackTarget } from './stack-target'

export default async function globalSetup(config: FullConfig): Promise<() => Promise<void>> {
	const stack = readStackTarget()
	await assertStackHealthy(stack)
	process.env.E2E_RUN_ID = Date.now().toString(36)

	const database = connectStackDatabase(stack.databaseUrl)
	try {
		if (!(await database.isMultiplayerPromptingEnabled())) {
			throw new Error('Multiplayer prompting is off for this stack; the multiplayer journey needs it on.')
		}
	} finally {
		await database.close()
	}

	const directory = authDirectory(stack.stackId)
	await rm(directory, { recursive: true, force: true })
	await mkdir(directory, { recursive: true, mode: 0o700 })
	const browser = await chromium.launch()
	try {
		const slots = Array.from({ length: config.workers }, (_, slot) => slot)
		const manifest = Object.fromEntries(
			await Promise.all(
				slots.map(async (slot) => {
					const actors = await Promise.all(
						ROLES.map(async (role: ActorRole) => {
							const email = actorEmail(slot, role)
							const storageStatePath = join(directory, `s${slot}-${role}.json`)
							const { userId } = await provisionActor({
								repoRoot: stack.repoRoot,
								databaseUrl: stack.databaseUrl,
								browser,
								appUrl: stack.appUrl,
								email,
								role,
								storageStatePath,
							})
							return [role, { role, userId, email, storageStatePath }] as const
						}),
					)
					return [String(slot), Object.fromEntries(actors)] as const
				}),
			),
		) as ActorManifest
		await writeFile(manifestPath(stack.stackId), JSON.stringify(manifest, null, '\t'), { mode: 0o600 })
	} finally {
		await browser.close()
	}

	// The storage states hold live session cookies; they exist only while the run does.
	return () => rm(directory, { recursive: true, force: true })
}
