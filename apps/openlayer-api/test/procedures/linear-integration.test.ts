import { linearIntegrations } from '@openlayer/db/tables/linear-integrations'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { call } from '@orpc/server'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'

import { LinearIssueUnavailableError } from '../../src/lib/linear-service'
import { getOrgSettingsEffectProcedure as liveGetOrgSettingsProcedure } from '../../src/orpc/api/auth/admin/organizations-settings-get.effect'
import { setOrgSettingsEffectProcedure as liveSetOrgSettingsProcedure } from '../../src/orpc/api/auth/admin/organizations-settings-set.effect'
import { getUserSettingsEffectProcedure as liveGetUserSettingsProcedure } from '../../src/orpc/api/auth/user/settings-get.effect'
import { disconnectLinearProcedure } from '../../src/orpc/api/integrations/linear/disconnect'
import { getLinearIssueProcedure } from '../../src/orpc/api/integrations/linear/get-issue'
import { getLinearIssueMetadataProcedure } from '../../src/orpc/api/integrations/linear/get-issue-metadata'
import { getLinearStatusProcedure } from '../../src/orpc/api/integrations/linear/get-status'
import { createMockApiContext, createMockLinearService } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('linear-integration', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let effectRuntime: ReturnType<typeof createRuntimeWithTestPostgresLayer> | undefined
	let setOrgSettingsProcedure!: typeof liveSetOrgSettingsProcedure
	let getUserSettingsProcedure!: typeof liveGetUserSettingsProcedure
	let getOrgSettingsProcedure!: typeof liveGetOrgSettingsProcedure

	let testCounter = 0
	const getUniqueUserId = () => `user_linear_${++testCounter}`

	const makeUserAuth = (userId: string) => ({
		userId,
		role: 'member' as const,
		via: 'session' as const,
		credentialId: 'test-credential-id',
	})

	const makeAdminAuth = (userId: string) => ({
		userId,
		role: 'admin' as const,
		via: 'session' as const,
		credentialId: 'test-credential-id',
	})

	beforeAll(async () => {
		const testDb = await createTestDb('linear_integration')
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		effectRuntime = createRuntimeWithTestPostgresLayer(db)
		setOrgSettingsProcedure = bindProcedureToRuntime(liveSetOrgSettingsProcedure, effectRuntime)
		getUserSettingsProcedure = bindProcedureToRuntime(liveGetUserSettingsProcedure, effectRuntime)
		getOrgSettingsProcedure = bindProcedureToRuntime(liveGetOrgSettingsProcedure, effectRuntime)
	}, 30000)

	afterEach(async () => {
		await db.delete(linearIntegrations)
		await db.update(organizationSettings).set({ linear_integration_enabled: false })
	})

	afterAll(async () => {
		await effectRuntime?.dispose()
		await cleanupTestDb?.()
	}, 30000)

	test('getStatus returns not connected when no integration exists', async () => {
		const userId = getUniqueUserId()
		const linear = createMockLinearService({
			getIntegrationStatus: async () => ({
				enabled: false,
				connected: false,
				needsReauth: false,
			}),
		})

		const result = await call(
			getLinearStatusProcedure,
			{},
			{
				context: createMockApiContext({
					auth: makeUserAuth(userId),
					services: {
						db,
						linear,
					},
				}),
			},
		)

		expect(result.enabled).toBe(false)
		expect(result.connected).toBe(false)
		expect(result.needsReauth).toBe(false)
	})

	test.each([
		['metadata', getLinearIssueMetadataProcedure, 'getIssueMetadata'],
		['full issue', getLinearIssueProcedure, 'getIssue'],
	] as const)('returns typed unavailable-ticket data from %s lookup', async (_name, procedure, method) => {
		const linear = createMockLinearService({
			[method]: async () => {
				throw new LinearIssueUnavailableError('cpq-116')
			},
		})

		await expect(
			call(
				procedure,
				{ issueId: 'cpq-116' },
				{
					context: createMockApiContext({
						auth: makeUserAuth(getUniqueUserId()),
						services: { db, linear },
					}),
				},
			),
		).rejects.toMatchObject({
			code: 'NOT_FOUND',
			data: {
				message:
					"Couldn't load Linear ticket CPQ-116. It may not exist, or the Linear integration may not have access to its team/subteam.",
				resolutionHint: { text: 'Check your Linear integration', anchorText: 'settings' },
			},
		})
	})

	test('keeps unknown Linear lookup failures generic', async () => {
		const linear = createMockLinearService({
			getIssueMetadata: async () => {
				throw new Error('provider secret')
			},
		})

		await expect(
			call(
				getLinearIssueMetadataProcedure,
				{ issueId: 'CPQ-116' },
				{
					context: createMockApiContext({
						auth: makeUserAuth(getUniqueUserId()),
						services: { db, linear },
					}),
				},
			),
		).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', data: undefined })
	})

	test('getStatus returns connected when integration exists', async () => {
		const userId = getUniqueUserId()
		const linear = createMockLinearService({
			getIntegrationStatus: async () => ({
				enabled: true,
				connected: true,
				needsReauth: false,
			}),
		})

		const result = await call(
			getLinearStatusProcedure,
			{},
			{
				context: createMockApiContext({
					auth: makeUserAuth(userId),
					services: {
						db,
						linear,
					},
				}),
			},
		)

		expect(result.enabled).toBe(true)
		expect(result.connected).toBe(true)
		expect(result.needsReauth).toBe(false)
	})

	test('disconnect calls through to linear.disconnect', async () => {
		const userId = getUniqueUserId()
		let disconnected = false

		const linear = createMockLinearService({
			disconnect: async () => {
				disconnected = true
				return { success: true }
			},
		})

		const result = await call(
			disconnectLinearProcedure,
			{},
			{
				context: createMockApiContext({
					auth: makeAdminAuth(userId),
					services: {
						db,
						linear,
					},
				}),
			},
		)

		expect(result.success).toBe(true)
		expect(disconnected).toBe(true)
	})

	test('instance settings get/set includes linearIntegrationEnabled', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const linear = createMockLinearService()

		// GET defaults to false
		const getResult = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: adminAuth,
					services: {
						db,
						linear,
					},
				}),
			},
		)
		expect(getResult.linearIntegrationEnabled).toBe(false)

		// SET to true
		const setResult = await call(
			setOrgSettingsProcedure,
			{ linearIntegrationEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services: {
						db,
						linear,
					},
				}),
			},
		)
		expect(setResult.linearIntegrationEnabled).toBe(true)

		// GET returns true
		const getAfter = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: adminAuth,
					services: {
						db,
						linear,
					},
				}),
			},
		)
		expect(getAfter.linearIntegrationEnabled).toBe(true)
	})

	test('user settings effective.linearEnabled computes from the instance setting and linear integration', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)
		const linear = createMockLinearService()

		// No integration, instance setting off => linearEnabled = false
		const result1 = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: userAuth,
					services: {
						db,
						linear,
					},
				}),
			},
		)
		expect(result1.effective.linearEnabled).toBe(false)
		expect(result1.orgSettings.linearIntegrationEnabled).toBe(false)
		expect(result1.linearNeedsReauth).toBe(false)

		// Enable the instance setting, but still no linear integration row => linearEnabled = false
		await call(
			setOrgSettingsProcedure,
			{ linearIntegrationEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services: {
						db,
						linear,
					},
				}),
			},
		)

		const result2 = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: userAuth,
					services: {
						db,
						linear,
					},
				}),
			},
		)
		expect(result2.effective.linearEnabled).toBe(false)
		expect(result2.orgSettings.linearIntegrationEnabled).toBe(true)

		// Insert a linear integration row
		await db.insert(linearIntegrations).values({
			access_token: 'test-access-token',
			refresh_token: 'test-refresh-token',
			token_expires_at: BigInt(Date.now() + 3600 * 1000),
			scopes: 'read,write,comments:create',
			connected_by: userId,
			needs_reauth: false,
		})

		// Now the setting is on and an integration is present => linearEnabled = true
		const result3 = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: userAuth,
					services: {
						db,
						linear,
					},
				}),
			},
		)
		expect(result3.effective.linearEnabled).toBe(true)
		expect(result3.linearNeedsReauth).toBe(false)
	})
})
