import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { makeIdentity, type MembershipCommand } from '@openlayer/identity'
import {
	FakeIdentityProvider,
	type MintedCredentialInput,
	mintCredential,
	seedIdentity,
} from '@openlayer/identity/testing'
import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
} from '@openlayer/test-fixtures/external-test-services'
import { Effect } from 'effect'
import { generateKeyPair, SignJWT } from 'jose'
import pLimit from 'p-limit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb, type TestDb } from '../utils/test-db'

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

await requireExternalTestServices()

type AuthLevel = 'public' | 'member' | 'admin' | 'member + metrics audience' | 'launch token' | 'daemon token'

type GateCredential =
	| 'anonymous'
	| 'session_of_non_member'
	| 'member_session'
	| 'admin_session'
	| 'personal_access_token_of_admin'
	| 'daemon'

const GATE_CREDENTIALS: ReadonlyArray<GateCredential> = [
	'anonymous',
	'session_of_non_member',
	'member_session',
	'admin_session',
	'personal_access_token_of_admin',
	'daemon',
]

/** `authentication_unavailable` is never expected: it means the app could not evaluate the credential. */
type GateOutcome = 'unauthorized' | 'forbidden' | 'passes_gate' | 'authentication_unavailable'

interface ExpectedGateRow {
	readonly plane: 'api' | 'daemon'
	readonly procedure: string
	readonly path: string
	readonly authLevel: AuthLevel
	readonly patAccepted: string
}

type CredentialHeaders = Readonly<Record<GateCredential, Readonly<Record<string, string>>>>

/** The credentials one row is called with. */
type CredentialFactory = () => Promise<CredentialHeaders>

const expectedRows: ReadonlyArray<ExpectedGateRow> = readFileSync(
	join(import.meta.dirname, 'authorization-gates.expected.csv'),
	'utf8',
)
	.trim()
	.split('\n')
	.slice(1)
	.map((line) => {
		const [plane, procedure, http, authLevel, patAccepted] = line.split(',')
		const path = http?.split(' ')[1]
		if (!plane || !procedure || !path || !authLevel || !patAccepted) throw new Error(`malformed row: ${line}`)
		return {
			plane: plane as ExpectedGateRow['plane'],
			procedure,
			path,
			authLevel: authLevel as AuthLevel,
			patAccepted,
		}
	})

function expectedOutcome(row: ExpectedGateRow, credential: GateCredential): GateOutcome {
	if (row.plane === 'daemon') return credential === 'daemon' ? 'passes_gate' : 'unauthorized'
	switch (row.authLevel) {
		case 'public':
			return 'passes_gate'
		// The launch token travels in the request body, so no header credential satisfies it.
		case 'launch token':
		case 'daemon token':
			return 'unauthorized'
		case 'member':
		case 'admin':
		case 'member + metrics audience': {
			// The ledger resolves a person without an active membership to no principal at all.
			if (credential === 'anonymous' || credential === 'daemon' || credential === 'session_of_non_member') {
				return 'unauthorized'
			}
			if (credential === 'admin_session') return 'passes_gate'
			// A personal access token acts with the member role, whoever owns it.
			if (row.authLevel === 'member') {
				return credential === 'member_session' || row.patAccepted === 'yes' ? 'passes_gate' : 'forbidden'
			}
			// The metrics page is closed to members until an admin opens it, and this server has not.
			return 'forbidden'
		}
	}
}

async function classify(response: Response): Promise<GateOutcome> {
	if (response.status === 401) return 'unauthorized'
	if (response.status !== 403 && response.status !== 503) {
		await response.body?.cancel()
		return 'passes_gate'
	}
	const body = (await response.json().catch(() => null)) as { error?: string } | null
	if (response.status === 503) {
		return body?.error === 'Authentication unavailable' ? 'authentication_unavailable' : 'passes_gate'
	}
	return 'forbidden'
}

// A gate rejects before the handler runs, so a handler still running at the deadline has passed it.
const HANDLER_DEADLINE_MS = 5_000

type AppFetch = (request: Request) => Response | Promise<Response>

async function gateOutcome(fetchApp: AppFetch, row: ExpectedGateRow, headers: Readonly<Record<string, string>>) {
	const request = new Request(`http://authz.test${row.path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: '{}',
	})
	let timer: ReturnType<typeof setTimeout> | undefined
	const deadline = new Promise<GateOutcome>((resolve) => {
		timer = setTimeout(() => resolve('passes_gate'), HANDLER_DEADLINE_MS)
	})
	try {
		return await Promise.race([Promise.resolve(fetchApp(request)).then(classify), deadline])
	} finally {
		clearTimeout(timer)
	}
}

/**
 * Ledger credentials for an admin, a member, and a user with no membership. Every row gets freshly minted ones, because auth.session.end with body {} ends the
 * session that calls it.
 */
async function identityCredentials(testDb: TestDb): Promise<CredentialFactory> {
	const { userIds } = await run(
		seedIdentity(testDb.db, {
			users: [{}, {}, {}],
			memberships: [
				{ user: 0, role: 'admin' },
				{ user: 1, role: 'member' },
			],
		}),
	)
	const [adminId, memberId, outsiderId] = userIds
	if (!adminId || !memberId || !outsiderId) throw new Error('identity seed returned no rows')
	const headersOf = async (input: MintedCredentialInput) => (await run(mintCredential(testDb.db, input))).headers

	return async () => {
		const [nonMemberSession, memberSession, adminSession, adminToken, daemon] = await Promise.all([
			headersOf({ kind: 'session', userId: outsiderId }),
			headersOf({ kind: 'session', userId: memberId }),
			headersOf({ kind: 'session', userId: adminId }),
			headersOf({ kind: 'personal_access_token', userId: adminId }),
			headersOf({ kind: 'daemon', userId: memberId, hostId: 'host-authz' }),
		])
		return {
			anonymous: {},
			session_of_non_member: nonMemberSession,
			member_session: memberSession,
			admin_session: adminSession,
			personal_access_token_of_admin: adminToken,
			daemon,
		}
	}
}

function expectedRow(procedure: string): ExpectedGateRow {
	const row = expectedRows.find((candidate) => candidate.procedure === procedure)
	if (!row) throw new Error(`no expectation row for ${procedure}`)
	return row
}

describe('authorization gates match the authorization matrix', () => {
	let testDb: TestDb | undefined
	let fetchApp: AppFetch | undefined
	let credentials: CredentialFactory | undefined

	beforeAll(async () => {
		testDb = await createTestDb('authz_gates')
		const databaseUrl = formatPostgresDatabaseUrl(getExternalTestServicesConfig(), testDb.databaseName)
		process.env.DATABASE_URL = databaseUrl
		process.env.DURABLE_STREAMS_ORIGIN ??= 'http://durable-streams.authz.test'
		process.env.APP_ORIGIN ??= 'http://app.authz.test'

		credentials = await identityCredentials(testDb)
		const { app } = await import('../../src/app')
		fetchApp = (request) => app.fetch(request)
	}, 60_000)

	afterAll(async () => {
		const { appRuntime } = await import('../../src/effects/app-runtime')
		await appRuntime.dispose()
		await testDb?.cleanup()
	}, 30_000)

	it('expects exactly the procedures and gates the router declares', () => {
		const repoRoot = join(import.meta.dirname, '../../../..')
		const check = spawnSync('bun', [join(repoRoot, 'scripts', 'authz-matrix.ts'), '--check'], {
			cwd: repoRoot,
			encoding: 'utf8',
		})
		expect(check.status, `${check.stdout}${check.stderr}`).toBe(0)
	})

	const limit = pLimit(8)

	// Given an admin, a member, a user with no membership, and one credential of each kind
	// When every procedure in authorization-gates.expected.csv is called over HTTP with body {}
	// Then each response's gate outcome is the one the procedure's auth level implies for that credential
	describe('with identity credentials', () => {
		it.each(expectedRows)('$plane $procedure ($authLevel)', async (row) => {
			if (!fetchApp || !credentials) throw new Error('app not initialized')
			const app = fetchApp
			const headers = await credentials()
			const actual = Object.fromEntries(
				await Promise.all(
					GATE_CREDENTIALS.map((credential) =>
						limit(async () => [credential, await gateOutcome(app, row, headers[credential])] as const),
					),
				),
			)
			const expected = Object.fromEntries(
				GATE_CREDENTIALS.map((credential) => [credential, expectedOutcome(row, credential)]),
			)
			expect(actual).toEqual(expected)
		})
	})

	describe('with identity credentials over time', () => {
		const memberRow = () => expectedRow('auth.user.settings.get')
		const adminRow = () => expectedRow('auth.admin.organizations.settings.get')

		async function seedAdminWith(extraUsers: ReadonlyArray<'admin' | 'member'>) {
			if (!testDb) throw new Error('database not initialized')
			const db = testDb.db
			const { userIds } = await run(
				seedIdentity(db, {
					users: [{}, ...extraUsers.map(() => ({}))],
					memberships: [
						{ user: 0, role: 'admin' },
						...extraUsers.map((role, index) => ({ user: index + 1, role })),
					],
				}),
			)
			const [adminId, ...others] = userIds
			if (!adminId) throw new Error('identity seed returned no rows')
			const adminSession = await run(mintCredential(db, { kind: 'session', userId: adminId }))
			const identity = makeIdentity({ db, identityProvider: new FakeIdentityProvider() })
			const change = async (command: MembershipCommand) => {
				const result = await run(
					identity.directory.change(
						{
							kind: 'member',
							principal: {
								kind: 'user',
								via: 'session',
								credentialId: adminSession.credentialId,
								userId: adminId,
								role: 'admin',
							},
						},
						command,
					),
				)
				expect(result.ok).toBe(true)
			}
			const mint = (input: MintedCredentialInput) => run(mintCredential(db, input))
			const headersOf = async (input: MintedCredentialInput) => (await mint(input)).headers
			return { others, change, mint, headersOf }
		}

		it('kills a deactivated member on the next request', async () => {
			if (!fetchApp) throw new Error('app not initialized')
			// Given a member session and a member personal access token that both pass a member gate
			const { others, change, headersOf } = await seedAdminWith(['member'])
			const memberId = others[0] ?? ''
			const session = await headersOf({ kind: 'session', userId: memberId })
			const token = await headersOf({ kind: 'personal_access_token', userId: memberId })
			expect(await gateOutcome(fetchApp, memberRow(), session)).toBe('passes_gate')
			expect(await gateOutcome(fetchApp, memberRow(), token)).toBe('passes_gate')

			// When an admin deactivates that member
			await change({ type: 'deactivate', userId: memberId })

			// Then the next request with either credential is unauthorized, and reactivation does not revive them
			expect(await gateOutcome(fetchApp, memberRow(), session)).toBe('unauthorized')
			expect(await gateOutcome(fetchApp, memberRow(), token)).toBe('unauthorized')
			await change({ type: 'reactivate', userId: memberId })
			expect(await gateOutcome(fetchApp, memberRow(), session)).toBe('unauthorized')
			expect(await gateOutcome(fetchApp, memberRow(), token)).toBe('unauthorized')
		})

		it('applies a demotion on the next request', async () => {
			if (!fetchApp) throw new Error('app not initialized')
			// Given a second admin whose session passes an admin gate
			const { others, change, headersOf } = await seedAdminWith(['admin'])
			const secondAdminId = others[0] ?? ''
			const session = await headersOf({ kind: 'session', userId: secondAdminId })
			expect(await gateOutcome(fetchApp, adminRow(), session)).toBe('passes_gate')

			// When the first admin demotes them to member
			await change({ type: 'changeRole', userId: secondAdminId, role: 'member' })

			// Then the next admin-gated request with the same session is forbidden
			expect(await gateOutcome(fetchApp, adminRow(), session)).toBe('forbidden')
		})

		it('never accepts an identity provider token as an API credential', async () => {
			if (!fetchApp) throw new Error('app not initialized')
			// Given an ID token signed by a key the API does not know and an opaque provider access token
			const providerKeys = await generateKeyPair('RS256')
			const idToken = await new SignJWT({ email: 'person@authz.test', azp: 'web' })
				.setProtectedHeader({ alg: 'RS256', kid: 'identity-provider-key' })
				.setIssuer('https://auth.authz.test')
				.setAudience('web')
				.setSubject('identity-provider-subject')
				.setIssuedAt()
				.setExpirationTime('1h')
				.sign(providerKeys.privateKey)

			// When either is sent as a bearer
			// Then both are unauthorized
			for (const token of [idToken, 'V1StGXR8_Z5jdHi6B-myT_opaque_access_token']) {
				expect(await gateOutcome(fetchApp, memberRow(), { authorization: `Bearer ${token}` })).toBe(
					'unauthorized',
				)
			}
		})

		it('ignores the session cookie on a cross-origin request', async () => {
			if (!fetchApp) throw new Error('app not initialized')
			// Given a web session cookie of a member
			const { others, mint } = await seedAdminWith(['member'])
			const session = await mint({ kind: 'session', userId: others[0] ?? '', client: 'web' })
			const cookie = `openlayer_session=${session.token}`
			const allowedOrigin = process.env.APP_ORIGIN ?? ''

			// When a member procedure is called with that cookie from another origin, and from the app origin
			// Then the foreign request is unauthorized and the app request passes the gate
			expect(await gateOutcome(fetchApp, memberRow(), { cookie, origin: 'https://evil.authz.test' })).toBe(
				'unauthorized',
			)
			expect(await gateOutcome(fetchApp, memberRow(), { cookie, origin: allowedOrigin })).toBe('passes_gate')
		})
	})
})
