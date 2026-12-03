// Provisions e2e users through the operator CLI and signs them in through Zitadel Login UI v2. The only code that
// sees a password or a setup link, and none of it runs in a traced context.

import { execFile } from 'node:child_process'
import { chmod, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { makeIdentity, type UserId } from '@openlayer/identity'
import { FakeIdentityProvider } from '@openlayer/identity/testing'
import type { Browser } from '@playwright/test'
import { drizzle } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import postgres from 'postgres'

const run = promisify(execFile)

export type ActorRole = 'owner' | 'collaborator' | 'viewer'

/**
 * Creates the person (invited as an administrator) or, when they already exist, issues a link that rotates their
 * password. Returns the one-time setup link, which is never logged: on failure only stderr is shown.
 */
async function issueSetupLink(repoRoot: string, email: string, exists: boolean): Promise<string> {
	const args = exists ? ['password-link', email] : ['make-admin', email, '--password-link']
	const result = await run('bun', ['--env-file=../../.env', 'src/openlayer-admin.ts', ...args], {
		cwd: join(repoRoot, 'apps/openlayer-api'),
	}).catch((error: { code?: number; stderr?: string }) => {
		throw new Error(`openlayer-admin ${args[0]} ${email} failed (exit ${error.code}): ${error.stderr}`)
	})
	const link = /link to set a (?:new )?password: (\S+)/i.exec(result.stdout)?.[1]
	if (!link) throw new Error(`openlayer-admin ${args[0]} ${email} printed no setup link: ${result.stderr}`)
	return link
}

async function withDirectory<T, E>(
	databaseUrl: string,
	use: (directory: ReturnType<typeof makeIdentity>['directory']) => Effect.Effect<T, E>,
): Promise<T> {
	const client = postgres(databaseUrl, { max: 1, onnotice: () => {} })
	try {
		// Membership reads and role changes are Postgres writes; the provider is never called.
		const { directory } = makeIdentity({ db: drizzle(client), identityProvider: new FakeIdentityProvider() })
		return await Effect.runPromise(use(directory))
	} finally {
		await client.end({ timeout: 5 })
	}
}

const pageStateProbe = (appOrigin: string) => {
	const path = location.pathname
	const app = location.origin === appOrigin
	if (document.querySelector('input[name=confirmPassword]')) return 'set-password'
	if (document.querySelector('input[type=password]')) return 'enter-password'
	if (path.includes('/authenticator/set')) return 'choose-method'
	if (path.includes('/loginname')) return 'login-name'
	if (path.includes('/verify')) return 'verify'
	if (app && document.querySelector('[aria-label="Open account menu"]')) return 'signed-in'
	return null
}

/**
 * Follows the setup link in a fresh untraced context and drives Login UI v2 by observed page state, as
 * scripts/verify-multiplayer.ts does, until the app shell shows the account menu. Saves the storage state with
 * mode 0600.
 */
async function signInThroughZitadel(input: {
	readonly browser: Browser
	readonly appUrl: string
	readonly email: string
	readonly setupLink: string
	readonly storageStatePath: string
}): Promise<void> {
	const password = `E2e-${crypto.randomUUID()}`
	const context = await input.browser.newContext({ ignoreHTTPSErrors: true })
	try {
		const page = await context.newPage()
		await page.goto(input.setupLink)
		const appOrigin = new URL(input.appUrl).origin
		let previous: string | null = null
		for (let step = 0; step < 12; step++) {
			// Waits for the next page state that differs from the one just handled.
			const state = (await page
				.waitForFunction(
					`(() => { const state = (${pageStateProbe.toString()})(${JSON.stringify(appOrigin)}); return state !== null && state !== ${JSON.stringify(previous)} ? state : null })()`,
					undefined,
					{ timeout: 30_000 },
				)
				.then((handle) => handle.jsonValue())) as string
			previous = state
			switch (state) {
				case 'set-password':
					await page.locator('input[name=password]').fill(password)
					await page.locator('input[name=confirmPassword]').fill(password)
					await page.locator('button[type=submit]').click()
					break
				case 'enter-password':
					await page.locator('input[type=password]').fill(password)
					await page.keyboard.press('Enter')
					break
				case 'login-name':
					await page.locator('input:not([type=hidden])').first().fill(input.email)
					await page.keyboard.press('Enter')
					break
				case 'choose-method':
					await page.locator('a[href*="password"]').first().click()
					break
				case 'verify':
					await page.locator('button[type=submit]').click()
					break
				case 'signed-in':
					await page.evaluate(() => localStorage.setItem('openlayer-hotkeys-guide-shown', 'true'))
					await mkdir(dirname(input.storageStatePath), { recursive: true })
					await context.storageState({ path: input.storageStatePath })
					await chmod(input.storageStatePath, 0o600)
					return
			}
		}
		throw new Error(`${input.email} did not reach the app after 12 sign-in steps`)
	} finally {
		await context.close()
	}
}

/**
 * Provisions the actor if needed, rotates its password, signs it in, and (for collaborator and viewer) sets its
 * role to member, so a read-only viewer is not an administrator. Every step is idempotent across runs.
 */
export async function provisionActor(input: {
	readonly repoRoot: string
	readonly databaseUrl: string
	readonly browser: Browser
	readonly appUrl: string
	readonly email: string
	readonly role: ActorRole
	readonly storageStatePath: string
}): Promise<{ readonly userId: UserId }> {
	const existing = await withDirectory(input.databaseUrl, (directory) =>
		Effect.gen(function* () {
			const user = yield* directory.findUserByEmail(input.email)
			const member = user ? yield* directory.getMember({ userId: user.id }) : null
			return member?.status === 'active' ? user : null
		}),
	)
	const setupLink = await issueSetupLink(input.repoRoot, input.email, existing !== null)
	await signInThroughZitadel({ ...input, setupLink })
	return withDirectory(input.databaseUrl, (directory) =>
		Effect.gen(function* () {
			const user = yield* directory.findUserByEmail(input.email)
			if (!user) return yield* Effect.die(new Error(`${input.email} has no user row after sign-in`))
			if (input.role !== 'owner') {
				const result = yield* directory.change(
					{ kind: 'operator', reason: 'openlayer e2e actor role' },
					{ type: 'changeRole', userId: user.id, role: 'member' },
				)
				if (!result.ok) return yield* Effect.die(new Error(`changeRole refused: ${result.refusal}`))
			}
			return { userId: user.id }
		}),
	)
}
