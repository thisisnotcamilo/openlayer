import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

import { artifacts } from '@openlayer/db/tables/artifacts'
import { githubIntegrationRepositories } from '@openlayer/db/tables/github-integration-repositories'
import { githubIntegrations } from '@openlayer/db/tables/github-integrations'
import { organizationSettings } from '@openlayer/db/tables/organization-settings'
import { tasks } from '@openlayer/db/tables/tasks'
import { userSettings } from '@openlayer/db/tables/user-settings'
import { seedIdentity } from '@openlayer/identity/testing'
import { call } from '@orpc/server'
import { and, eq } from 'drizzle-orm'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { Effect } from 'effect'
import { hash } from 'ohash'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { getOrgSettingsEffectProcedure as liveGetOrgSettingsProcedure } from '../../src/orpc/api/auth/admin/organizations-settings-get.effect'
import { setOrgSettingsEffectProcedure as liveSetOrgSettingsProcedure } from '../../src/orpc/api/auth/admin/organizations-settings-set.effect'
import { setAdminUserMetricsAdvancedProcedure } from '../../src/orpc/api/auth/admin/users-set-metrics-advanced'
import { getUserInfoEffectProcedure as liveGetUserInfoProcedure } from '../../src/orpc/api/auth/user/info.effect'
import { getUserSettingsEffectProcedure as liveGetUserSettingsProcedure } from '../../src/orpc/api/auth/user/settings-get.effect'
import { updateUserSettingsEffectProcedure as liveUpdateUserSettingsProcedure } from '../../src/orpc/api/auth/user/settings-update.effect'
import { syncV2SessionsProcedure } from '../../src/orpc/api/sync/v2/sessions'
import { daemonGetSettingsEffectProcedure as liveDaemonGetSettingsProcedure } from '../../src/orpc/daemon/settings/get.effect'
import { createMockApiContext, createMockDaemonContext } from '../mocks'
import { bindProcedureToRuntime, createRuntimeWithTestPostgresLayer } from '../utils/effect-procedure-test-runtime'
import { requireExternalTestServices } from '../utils/external-test-services'
import { createTestDb } from '../utils/test-db'

await requireExternalTestServices()

describe('settings', async () => {
	let cleanupTestDb: (() => Promise<void>) | undefined
	let db: PostgresJsDatabase
	let effectRuntime: ReturnType<typeof createRuntimeWithTestPostgresLayer> | undefined
	let daemonGetSettingsProcedure: typeof liveDaemonGetSettingsProcedure
	let getUserSettingsProcedure!: typeof liveGetUserSettingsProcedure
	let updateUserSettingsProcedure!: typeof liveUpdateUserSettingsProcedure
	let getOrgSettingsProcedure!: typeof liveGetOrgSettingsProcedure
	let setOrgSettingsProcedure!: typeof liveSetOrgSettingsProcedure
	let getUserInfoProcedure!: typeof liveGetUserInfoProcedure

	const services = {
		get db() {
			return db
		},
	}

	// Each test uses a unique userId to avoid inter-test interference
	let testCounter = 0
	const getUniqueUserId = () => `user_settings_${++testCounter}`

	// The server has one settings row, so each test starts from the row the migrations wrote and no GitHub installation.
	let migratedSettings: typeof organizationSettings.$inferSelect | undefined
	beforeEach(async () => {
		await db.delete(githubIntegrations)
		if (migratedSettings) await db.update(organizationSettings).set(migratedSettings)
	})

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

	const makeDaemonAuth = (userId: string) => ({
		userId,
		hostId: 'test-host',
	})

	beforeAll(async () => {
		const testDb = await createTestDb('settings')
		;[migratedSettings] = await testDb.db.select().from(organizationSettings)
		cleanupTestDb = testDb.cleanup
		db = testDb.db
		effectRuntime = createRuntimeWithTestPostgresLayer(db)
		daemonGetSettingsProcedure = bindProcedureToRuntime(liveDaemonGetSettingsProcedure, effectRuntime)
		getUserSettingsProcedure = bindProcedureToRuntime(liveGetUserSettingsProcedure, effectRuntime)
		getOrgSettingsProcedure = bindProcedureToRuntime(liveGetOrgSettingsProcedure, effectRuntime)
		setOrgSettingsProcedure = bindProcedureToRuntime(liveSetOrgSettingsProcedure, effectRuntime)
		getUserInfoProcedure = bindProcedureToRuntime(liveGetUserInfoProcedure, effectRuntime)
		updateUserSettingsProcedure = bindProcedureToRuntime(liveUpdateUserSettingsProcedure, effectRuntime)
	}, 60000)

	afterAll(async () => {
		await effectRuntime?.dispose()
		await cleanupTestDb?.()
	}, 30000)

	test('user settings GET returns defaults when no rows exist', async () => {
		const userId = getUniqueUserId()
		const result = await call(
			getUserSettingsProcedure,
			{},
			{ context: createMockApiContext({ auth: makeUserAuth(userId), services }) },
		)

		expect(result.userSettings.theme).toBe('vercel-dark-vscode')
		expect(result.userSettings.experimentalSubagentsEnabled).toBe(false)
		expect(result.userSettings.claudeCodeEffectRuntimeEnabled).toBe(false)
		expect(result.effective.claudeCodeEffectRuntimeEnabled).toBe(false)
		expect(result.orgSettings.experimentalSubagentsEnabled).toBe(false)
		expect(result.orgSettings.multiplayerPromptingEnabled).toBe(false)
		expect(result.effective.experimentalSubagentsEnabled).toBe(false)
		expect(result.userSettings.onboardingDismissedAt).toBeNull()
		expect(result.userSettings.firstTaskCompletedAt).toBeNull()
		expect(result.userSettings.firstStructuredWorkflowCompletedAt).toBeNull()
		expect(result.userSettings.firstInboundCommentReceivedAt).toBeNull()
		expect(result.userSettings.projectsV2Enabled).toBe(false)
		expect(result.userSettings.experiments).toEqual({})
	})

	test('experiment flags merge per key and survive unrelated updates', async () => {
		const userId = getUniqueUserId()
		const auth = makeUserAuth(userId)
		const context = createMockApiContext({ auth, services })

		const first = await call(
			updateUserSettingsProcedure,
			{ experiments: { githubPrPanelEnabled: true } },
			{ context },
		)
		expect(first.userSettings.experiments).toEqual({ githubPrPanelEnabled: true })

		const second = await call(
			updateUserSettingsProcedure,
			{ experiments: { scratchPadEnabled: true } },
			{ context },
		)
		expect(second.userSettings.experiments).toEqual({ githubPrPanelEnabled: true, scratchPadEnabled: true })

		const sparseUpdate = await call(updateUserSettingsProcedure, { theme: 'monokai' }, { context })
		expect(sparseUpdate.userSettings.experiments).toEqual({
			githubPrPanelEnabled: true,
			scratchPadEnabled: true,
		})

		const flippedOff = await call(
			updateUserSettingsProcedure,
			{ experiments: { githubPrPanelEnabled: false } },
			{ context },
		)
		expect(flippedOff.userSettings.experiments).toEqual({
			githubPrPanelEnabled: false,
			scratchPadEnabled: true,
		})

		const persisted = await call(getUserSettingsProcedure, {}, { context })
		expect(persisted.userSettings.experiments).toEqual({ githubPrPanelEnabled: false, scratchPadEnabled: true })
	})

	test('Projects V2 defaults off, supports opt-in and sparse updates, and ignores opt-out', async () => {
		const userId = getUniqueUserId()
		const auth = makeUserAuth(userId)
		const context = createMockApiContext({ auth, services })

		const enabled = await call(updateUserSettingsProcedure, { projectsV2Enabled: true }, { context })
		expect(enabled.userSettings.projectsV2Enabled).toBe(true)

		const sparseUpdate = await call(updateUserSettingsProcedure, { theme: 'monokai' }, { context })
		expect(sparseUpdate.userSettings.projectsV2Enabled).toBe(true)

		const persistedEnabled = await call(getUserSettingsProcedure, {}, { context })
		expect(persistedEnabled.userSettings.projectsV2Enabled).toBe(true)

		const disabled = await call(updateUserSettingsProcedure, { projectsV2Enabled: false }, { context })
		expect(disabled.userSettings.projectsV2Enabled).toBe(true)

		const persistedAfterOptOut = await call(getUserSettingsProcedure, {}, { context })
		expect(persistedAfterOptOut.userSettings.projectsV2Enabled).toBe(true)
	})

	test('Projects V2 opt-out on a new settings row stays off', async () => {
		const userId = getUniqueUserId()
		const context = createMockApiContext({ auth: makeUserAuth(userId), services })

		const result = await call(updateUserSettingsProcedure, { projectsV2Enabled: false }, { context })
		expect(result.userSettings.projectsV2Enabled).toBe(false)
	})

	test('user settings GET returns persisted onboarding timestamps', async () => {
		const userId = getUniqueUserId()
		const timestamps = {
			onboardingDismissedAt: 1_700_000_000_001,
			firstTaskCompletedAt: 1_700_000_000_002,
			firstStructuredWorkflowCompletedAt: 1_700_000_000_003,
			firstInboundCommentReceivedAt: 1_700_000_000_004,
		}
		await db.insert(userSettings).values({
			user_id: userId,
			onboarding_dismissed_at: BigInt(timestamps.onboardingDismissedAt),
			first_task_completed_at: BigInt(timestamps.firstTaskCompletedAt),
			first_structured_workflow_completed_at: BigInt(timestamps.firstStructuredWorkflowCompletedAt),
			first_inbound_comment_received_at: BigInt(timestamps.firstInboundCommentReceivedAt),
		})

		const result = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({ auth: makeUserAuth(userId), services }),
			},
		)

		expect(result.userSettings).toMatchObject(timestamps)
	})

	test('user can set and clear onboarding dismissal without changing milestones', async () => {
		const userId = getUniqueUserId()
		const auth = makeUserAuth(userId)
		const dismissedAt = Date.now()

		const dismissed = await call(
			updateUserSettingsProcedure,
			{ onboardingDismissedAt: dismissedAt },
			{ context: createMockApiContext({ auth, services }) },
		)
		expect(dismissed.userSettings.onboardingDismissedAt).toBe(dismissedAt)
		expect(dismissed.userSettings.firstTaskCompletedAt).toBeNull()

		const cleared = await call(
			updateUserSettingsProcedure,
			{ onboardingDismissedAt: null },
			{ context: createMockApiContext({ auth, services }) },
		)
		expect(cleared.userSettings.onboardingDismissedAt).toBeNull()
		expect(cleared.userSettings.firstTaskCompletedAt).toBeNull()
	})

	test('user settings update does not accept milestone timestamps', async () => {
		const userId = getUniqueUserId()
		const auth = makeUserAuth(userId)

		const result = await call(
			updateUserSettingsProcedure,
			{
				firstTaskCompletedAt: Date.now(),
				firstStructuredWorkflowCompletedAt: Date.now(),
				firstInboundCommentReceivedAt: Date.now(),
			} as never,
			{ context: createMockApiContext({ auth, services }) },
		)

		expect(result.userSettings.firstTaskCompletedAt).toBeNull()
		expect(result.userSettings.firstStructuredWorkflowCompletedAt).toBeNull()
		expect(result.userSettings.firstInboundCommentReceivedAt).toBeNull()
	})

	test('legacy Claude runtime setting remains API-compatible', async () => {
		const userId = getUniqueUserId()
		const userAuth = makeUserAuth(userId)

		const updateResult = await call(
			updateUserSettingsProcedure,
			{ claudeCodeEffectRuntimeEnabled: true },
			{ context: createMockApiContext({ auth: userAuth, services }) },
		)
		expect(updateResult.userSettings.claudeCodeEffectRuntimeEnabled).toBe(true)
		expect(updateResult.effective.claudeCodeEffectRuntimeEnabled).toBe(true)

		const getResult = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({ auth: userAuth, services }),
			},
		)
		expect(getResult.userSettings.claudeCodeEffectRuntimeEnabled).toBe(true)

		const daemonResult = await call(
			daemonGetSettingsProcedure,
			{},
			{
				context: createMockDaemonContext({ auth: makeDaemonAuth(userId), services }),
			},
		)
		expect(daemonResult.claudeCodeEffectRuntimeEnabled).toBe(true)
	})

	test('user settings UPDATE creates row and GET returns it', async () => {
		const userId = getUniqueUserId()
		const auth = makeUserAuth(userId)

		const updateResult = await call(
			updateUserSettingsProcedure,
			{ theme: 'monokai' },
			{
				context: createMockApiContext({
					auth,
					services,
				}),
			},
		)
		expect(updateResult.userSettings.theme).toBe('monokai')
		expect(updateResult.orgSettings.linearIntegrationEnabled).toBe(false)

		const getResult = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth,
					services,
				}),
			},
		)
		expect(getResult.userSettings.theme).toBe('monokai')
	})

	test('user settings UPDATE updates existing row', async () => {
		const userId = getUniqueUserId()
		const auth = makeUserAuth(userId)

		// Create initial row
		await call(
			updateUserSettingsProcedure,
			{ theme: 'monokai' },
			{
				context: createMockApiContext({
					auth,
					services,
				}),
			},
		)

		// Update it
		const result = await call(
			updateUserSettingsProcedure,
			{ theme: 'dracula' },
			{
				context: createMockApiContext({
					auth,
					services,
				}),
			},
		)
		expect(result.userSettings.theme).toBe('dracula')
	})

	test('FEATURE_DISABLED_BY_ORG: user cannot enable subagents when org has it disabled', async () => {
		const userId = getUniqueUserId()
		await expect(
			call(
				updateUserSettingsProcedure,
				{ experimentalSubagentsEnabled: true },
				{
					context: createMockApiContext({
						auth: makeUserAuth(userId),
						services,
					}),
				},
			),
		).rejects.toThrow()
	})

	test('admin org settings CRUD flow', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		// GET defaults
		const getResult = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(getResult.experimentalSubagentsEnabled).toBe(false)

		// SET to true
		const setResult = await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(setResult.experimentalSubagentsEnabled).toBe(true)

		// GET returns true
		const getAfter = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(getAfter.experimentalSubagentsEnabled).toBe(true)
	})

	test('multiplayer prompting defaults false, round-trips, projects to users, and preserves sparse settings', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		const defaults = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({ auth: adminAuth, services }),
			},
		)
		expect(defaults.multiplayerPromptingEnabled).toBe(false)

		await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({ auth: adminAuth, services }),
			},
		)
		const enabled = await call(
			setOrgSettingsProcedure,
			{ multiplayerPromptingEnabled: true },
			{
				context: createMockApiContext({ auth: adminAuth, services }),
			},
		)
		expect(enabled.multiplayerPromptingEnabled).toBe(true)
		expect(enabled.experimentalSubagentsEnabled).toBe(true)

		const userSettings = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({ auth: userAuth, services }),
			},
		)
		expect(userSettings.orgSettings.multiplayerPromptingEnabled).toBe(true)
	})

	test('admin org settings defaultTaskShareLevel defaults to read and round-trips read/edit', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		const getResult = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(getResult.defaultTaskShareLevel).toBe('read')

		const setEdit = await call(
			setOrgSettingsProcedure,
			{ defaultTaskShareLevel: 'edit' },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(setEdit.defaultTaskShareLevel).toBe('edit')

		const getEdit = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(getEdit.defaultTaskShareLevel).toBe('edit')

		const setRead = await call(
			setOrgSettingsProcedure,
			{ defaultTaskShareLevel: 'read' },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(setRead.defaultTaskShareLevel).toBe('read')
	})

	test('admin org settings rejects invalid defaultTaskShareLevel', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		await expect(
			call(
				setOrgSettingsProcedure,
				{ defaultTaskShareLevel: 'comment' as 'read' },
				{
					context: createMockApiContext({
						auth: adminAuth,
						services,
					}),
				},
			),
		).rejects.toThrow()
	})

	test('enableCreatingPubliclyShareableLinks defaults to true, set/get roundtrip, and user settings includes it', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		// Default is true
		const getResult = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(getResult.enableCreatingPubliclyShareableLinks).toBe(true)

		// Set to false
		const setResult = await call(
			setOrgSettingsProcedure,
			{ enableCreatingPubliclyShareableLinks: false },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(setResult.enableCreatingPubliclyShareableLinks).toBe(false)

		// GET returns false after set
		const getAfter = await call(
			getOrgSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(getAfter.enableCreatingPubliclyShareableLinks).toBe(false)

		// user settings response includes the org setting
		const userSettingsResult = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)
		expect(userSettingsResult.orgSettings.enableCreatingPubliclyShareableLinks).toBe(false)
	})

	test('admin toggle-off revokes existing artifact share links', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		// Seed a task and artifact with sharing enabled
		const [task] = await db
			.insert(tasks)
			.values({
				name: `settings revoke test task ${randomUUID().slice(0, 8)}`,
				resource_owner_user_id: userId,
				created_by: userId,
				default_working_directory: tmpdir(),
				setup_status: 'completed',
			})
			.returning()
		if (!task) throw new Error('Failed to create task')

		const content = `revoke test content ${randomUUID()}`
		const [artifact] = await db
			.insert(artifacts)
			.values({
				task_id: task.id,
				file_name: `revoke-test-${randomUUID().slice(0, 8)}.md`,
				content,
				content_hash: hash(content),
				resource_owner_user_id: userId,
				created_by: userId,
				share_key: randomUUID(),
				shared_by: userId,
				share_enabled: true,
			})
			.returning()
		if (!artifact) throw new Error('Failed to create artifact')

		// Verify artifact starts with share_enabled = true
		const [before] = await db.select().from(artifacts).where(eq(artifacts.id, artifact.id)).limit(1)
		expect(before?.share_enabled).toBe(true)

		// Admin disables sharing at org level
		const setResult = await call(
			setOrgSettingsProcedure,
			{ enableCreatingPubliclyShareableLinks: false },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)
		expect(setResult.enableCreatingPubliclyShareableLinks).toBe(false)

		// The artifact should now have share_enabled = false (bulk revoked)
		const [after] = await db.select().from(artifacts).where(eq(artifacts.id, artifact.id)).limit(1)
		expect(after?.share_enabled).toBe(false)
		// share_key should be preserved (for potential re-enable)
		expect(after?.share_key).toBe(artifact.share_key)
	})

	test('user can enable subagents when org allows it', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		// First enable at org level
		await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// Now user can enable
		const result = await call(
			updateUserSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		expect(result.userSettings.experimentalSubagentsEnabled).toBe(true)
		expect(result.orgSettings.experimentalSubagentsEnabled).toBe(true)
		expect(result.effective.experimentalSubagentsEnabled).toBe(true)
	})

	test('effective merge: org=true AND user=false => effective=false', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		// Enable org
		await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// User keeps subagents off (default)
		const result = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		expect(result.effective.experimentalSubagentsEnabled).toBe(false)
		expect(result.orgSettings.experimentalSubagentsEnabled).toBe(true)
		expect(result.userSettings.experimentalSubagentsEnabled).toBe(false)
	})

	test('effective merge: org=false AND user=true => effective=false', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		// Enable org first so user can enable
		await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// Enable user setting
		await call(
			updateUserSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		// Now disable org
		await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: false },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		const result = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		expect(result.effective.experimentalSubagentsEnabled).toBe(false)
		expect(result.orgSettings.experimentalSubagentsEnabled).toBe(false)
		expect(result.userSettings.experimentalSubagentsEnabled).toBe(true)
	})

	test('daemon settings GET defaults when no settings exist', async () => {
		const userId = getUniqueUserId()
		const daemonAuth = makeDaemonAuth(userId)

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{
				context: createMockDaemonContext({
					auth: daemonAuth,
					services,
				}),
			},
		)

		// With no org or user settings, defaults to false
		expect(result.experimentalSubagentsEnabled).toBe(false)
		expect(result.claudeCodeEffectRuntimeEnabled).toBe(false)
	})

	test('daemon settings GET: org=true AND user=false => effective=false', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const daemonAuth = makeDaemonAuth(userId)

		// Enable org setting
		await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// User has NOT enabled (no user_settings row => defaults to false)
		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{
				context: createMockDaemonContext({
					auth: daemonAuth,
					services,
				}),
			},
		)

		expect(result.experimentalSubagentsEnabled).toBe(false)
	})

	test('daemon settings GET: org=true AND user=true => effective=true', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)
		const daemonAuth = makeDaemonAuth(userId)

		// Enable org setting
		await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// Enable user setting
		await call(
			updateUserSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{
				context: createMockDaemonContext({
					auth: daemonAuth,
					services,
				}),
			},
		)

		expect(result.experimentalSubagentsEnabled).toBe(true)
	})

	test('daemon settings GET: org=true, user explicitly disables => effective=false', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)
		const daemonAuth = makeDaemonAuth(userId)

		// Enable org setting
		await call(
			setOrgSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// User enables then disables
		await call(
			updateUserSettingsProcedure,
			{ experimentalSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)
		await call(
			updateUserSettingsProcedure,
			{ experimentalSubagentsEnabled: false },
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{
				context: createMockDaemonContext({
					auth: daemonAuth,
					services,
				}),
			},
		)

		expect(result.experimentalSubagentsEnabled).toBe(false)
	})

	// ==================== Haiku Research Subagents Setting ====================

	test('haikuResearchSubagentsEnabled: defaults to false for user, true for org', async () => {
		const userId = getUniqueUserId()
		const result = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: makeUserAuth(userId),
					services,
				}),
			},
		)

		expect(result.userSettings.haikuResearchSubagentsEnabled).toBe(false)
		// The user has no row, so the user default (false) holds whatever the instance allows
		expect(result.effective.haikuResearchSubagentsEnabled).toBe(false)
	})

	test('FEATURE_DISABLED_BY_ORG: user cannot enable haiku when org has it disabled', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		// Explicitly disable at org level
		await call(
			setOrgSettingsProcedure,
			{ haikuResearchSubagentsEnabled: false },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		await expect(
			call(
				updateUserSettingsProcedure,
				{ haikuResearchSubagentsEnabled: true },
				{
					context: createMockApiContext({
						auth: userAuth,
						services,
					}),
				},
			),
		).rejects.toThrow()
	})

	test('user can enable haiku research subagents when org allows it', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		// Enable at org level
		await call(
			setOrgSettingsProcedure,
			{ haikuResearchSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// User enables the setting
		const result = await call(
			updateUserSettingsProcedure,
			{ haikuResearchSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		expect(result.userSettings.haikuResearchSubagentsEnabled).toBe(true)
		expect(result.orgSettings.haikuResearchSubagentsEnabled).toBe(true)
		expect(result.effective.haikuResearchSubagentsEnabled).toBe(true)
	})

	test('haiku effective merge: org=true AND user=false => effective=false', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		// Enable org
		await call(
			setOrgSettingsProcedure,
			{ haikuResearchSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// User keeps haiku off (default false)
		const result = await call(
			getUserSettingsProcedure,
			{},
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		expect(result.effective.haikuResearchSubagentsEnabled).toBe(false)
		expect(result.orgSettings.haikuResearchSubagentsEnabled).toBe(true)
		expect(result.userSettings.haikuResearchSubagentsEnabled).toBe(false)
	})

	test('daemon settings GET returns haikuResearchSubagentsEnabled: org=true AND user=true => true', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)
		const daemonAuth = makeDaemonAuth(userId)

		// Enable org
		await call(
			setOrgSettingsProcedure,
			{ haikuResearchSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: adminAuth,
					services,
				}),
			},
		)

		// Enable user
		await call(
			updateUserSettingsProcedure,
			{ haikuResearchSubagentsEnabled: true },
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{
				context: createMockDaemonContext({
					auth: daemonAuth,
					services,
				}),
			},
		)

		expect(result.haikuResearchSubagentsEnabled).toBe(true)
	})

	test('daemon settings GET returns haikuResearchSubagentsEnabled: defaults to false', async () => {
		const userId = getUniqueUserId()
		const daemonAuth = makeDaemonAuth(userId)

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{
				context: createMockDaemonContext({
					auth: daemonAuth,
					services,
				}),
			},
		)

		expect(result.haikuResearchSubagentsEnabled).toBe(false)
	})

	// ==================== Advanced Metrics audience (auth.user.info) ====================

	test('user info hides Advanced Metrics from a member until the org opens it to everyone', async () => {
		const memberContext = {
			context: createMockApiContext({ auth: makeUserAuth(getUniqueUserId()), services }),
		}

		const before = await call(getUserInfoProcedure, {}, memberContext)
		expect(before.advancedMetricsVisible).toBe(false)

		await call(
			setOrgSettingsProcedure,
			{ advancedMetricsVisibleToAllMembers: true },
			{ context: createMockApiContext({ auth: makeAdminAuth(getUniqueUserId()), services }) },
		)

		const after = await call(getUserInfoProcedure, {}, memberContext)
		expect(after.advancedMetricsVisible).toBe(true)
	})

	test('user info shows Advanced Metrics to an admin of an org that never opted in', async () => {
		const result = await call(
			getUserInfoProcedure,
			{},
			{ context: createMockApiContext({ auth: makeAdminAuth(getUniqueUserId()), services }) },
		)
		expect(result.advancedMetricsVisible).toBe(true)
	})

	test('advancedMetricsVisibleToAllMembers round-trips and survives an unrelated settings write', async () => {
		const userId = getUniqueUserId()
		const adminContext = { context: createMockApiContext({ auth: makeAdminAuth(userId), services }) }

		const defaults = await call(getOrgSettingsProcedure, {}, adminContext)
		expect(defaults.advancedMetricsVisibleToAllMembers).toBe(false)

		const set = await call(setOrgSettingsProcedure, { advancedMetricsVisibleToAllMembers: true }, adminContext)
		expect(set.advancedMetricsVisibleToAllMembers).toBe(true)

		await call(setOrgSettingsProcedure, { slackIntegrationEnabled: true }, adminContext)

		const after = await call(getOrgSettingsProcedure, {}, adminContext)
		expect(after.advancedMetricsVisibleToAllMembers).toBe(true)
		expect(after.slackIntegrationEnabled).toBe(true)
	})

	// ==================== Advanced Metrics Collection Toggle ====================

	test('collection flags default to false in org settings GET', async () => {
		const userId = getUniqueUserId()

		const result = await call(
			getOrgSettingsProcedure,
			{},
			{ context: createMockApiContext({ auth: makeAdminAuth(userId), services }) },
		)

		expect(result.commitTrackingEnabled).toBe(false)
		expect(result.prTrackingEnabled).toBe(false)
	})

	test('an org can turn commit tracking on and off; turning it off takes PR tracking with it', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		await db.update(organizationSettings).set({
			commit_tracking_enabled: true,
			pr_tracking_enabled: true,
		})

		const setOn = await call(
			setOrgSettingsProcedure,
			{ commitTrackingEnabled: true },
			{ context: createMockApiContext({ auth: adminAuth, services }) },
		)
		expect(setOn.commitTrackingEnabled).toBe(true)
		expect(setOn.prTrackingEnabled).toBe(true)

		const setOff = await call(
			setOrgSettingsProcedure,
			{ commitTrackingEnabled: false },
			{ context: createMockApiContext({ auth: adminAuth, services }) },
		)
		expect(setOff.commitTrackingEnabled).toBe(false)
		expect(setOff.prTrackingEnabled).toBe(false)

		const [row] = await db.select().from(organizationSettings).limit(1)
		expect(row?.commit_tracking_enabled).toBe(false)
		expect(row?.pr_tracking_enabled).toBe(false)
	})

	test('prTrackingEnabled is rejected without a GitHub App installation that reaches a repository', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		await expect(
			call(
				setOrgSettingsProcedure,
				{ prTrackingEnabled: true },
				{ context: createMockApiContext({ auth: adminAuth, services }) },
			),
		).rejects.toMatchObject({ code: 'GITHUB_INSTALLATION_REQUIRED' })

		// An installation with no repositories is not enough: there is nothing to read from.
		const [emptyInstallation] = await db
			.insert(githubIntegrations)
			.values({
				installation_id: `install-empty-${userId}`,
				account_id: '4242',
				account_login: 'acme',
				account_type: 'Organization',
				repository_selection: 'selected',
				permissions: { metadata: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' },
				installation_status: 'active',
				connected_by_user_id: userId,
				last_reconciled_at: BigInt(Date.now()),
			})
			.returning({ id: githubIntegrations.id })
		await expect(
			call(
				setOrgSettingsProcedure,
				{ prTrackingEnabled: true },
				{ context: createMockApiContext({ auth: adminAuth, services }) },
			),
		).rejects.toMatchObject({ code: 'GITHUB_INSTALLATION_REQUIRED' })

		// An archived repository cannot receive pushes, so it does not count as coverage either.
		await db.insert(githubIntegrationRepositories).values({
			integration_id: emptyInstallation!.id,
			github_repository_id: `repo-archived-${userId}`,
			owner_login: 'acme',
			repository_name: 'attic',
			full_name: 'acme/attic',
			private: true,
			default_branch: 'main',
			archived: true,
		})
		await expect(
			call(
				setOrgSettingsProcedure,
				{ prTrackingEnabled: true },
				{ context: createMockApiContext({ auth: adminAuth, services }) },
			),
		).rejects.toMatchObject({ code: 'GITHUB_INSTALLATION_REQUIRED' })

		// A live repository on a suspended installation is unreachable until GitHub restores it.
		await db.insert(githubIntegrationRepositories).values({
			integration_id: emptyInstallation!.id,
			github_repository_id: `repo-live-${userId}`,
			owner_login: 'acme',
			repository_name: 'repo',
			full_name: 'acme/repo',
			private: true,
			default_branch: 'main',
		})
		await db
			.update(githubIntegrations)
			.set({ installation_status: 'suspended' })
			.where(eq(githubIntegrations.id, emptyInstallation!.id))
		await expect(
			call(
				setOrgSettingsProcedure,
				{ prTrackingEnabled: true },
				{ context: createMockApiContext({ auth: adminAuth, services }) },
			),
		).rejects.toMatchObject({ code: 'GITHUB_INSTALLATION_REQUIRED' })

		const [row] = await db.select().from(organizationSettings).limit(1)
		expect(row?.pr_tracking_enabled ?? false).toBe(false)

		// Turning it off never needs an installation.
		await db.update(organizationSettings).set({ pr_tracking_enabled: true })
		await db.delete(githubIntegrations).where(eq(githubIntegrations.id, emptyInstallation!.id))
		const setOff = await call(
			setOrgSettingsProcedure,
			{ prTrackingEnabled: false },
			{ context: createMockApiContext({ auth: adminAuth, services }) },
		)
		expect(setOff.prTrackingEnabled).toBe(false)
	})

	test('an org with a covered repository can turn pr tracking on once commit tracking is on', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		const [installation] = await db
			.insert(githubIntegrations)
			.values({
				installation_id: `install-covered-${userId}`,
				account_id: '4242',
				account_login: 'acme',
				account_type: 'Organization',
				repository_selection: 'selected',
				permissions: { metadata: 'read', pull_requests: 'read', checks: 'read', statuses: 'read' },
				installation_status: 'active',
				connected_by_user_id: userId,
				last_reconciled_at: BigInt(Date.now()),
			})
			.returning({ id: githubIntegrations.id })
		await db.insert(githubIntegrationRepositories).values({
			integration_id: installation!.id,
			github_repository_id: `repo-${userId}`,
			owner_login: 'acme',
			repository_name: 'repo',
			full_name: 'acme/repo',
			private: true,
			default_branch: 'main',
		})

		// Without commit tracking there is nothing to credit a pull request through.
		await expect(
			call(
				setOrgSettingsProcedure,
				{ prTrackingEnabled: true },
				{ context: createMockApiContext({ auth: adminAuth, services }) },
			),
		).rejects.toMatchObject({ code: 'COMMIT_TRACKING_REQUIRED' })
		await expect(
			call(
				setOrgSettingsProcedure,
				{ commitTrackingEnabled: false, prTrackingEnabled: true },
				{ context: createMockApiContext({ auth: adminAuth, services }) },
			),
		).rejects.toMatchObject({ code: 'COMMIT_TRACKING_REQUIRED' })

		// Both in one write, or commit tracking already on, is enough.
		const setOn = await call(
			setOrgSettingsProcedure,
			{ commitTrackingEnabled: true, prTrackingEnabled: true },
			{ context: createMockApiContext({ auth: adminAuth, services }) },
		)
		expect(setOn.prTrackingEnabled).toBe(true)
		expect(setOn.commitTrackingEnabled).toBe(true)

		const [row] = await db.select().from(organizationSettings).limit(1)
		expect(row?.pr_tracking_enabled).toBe(true)
		expect(row?.commit_tracking_enabled).toBe(true)
	})

	test('other org settings writes do not disturb the collection flags', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		await db.update(organizationSettings).set({
			commit_tracking_enabled: true,
			pr_tracking_enabled: true,
		})

		const result = await call(
			setOrgSettingsProcedure,
			{ multiplayerPromptingEnabled: false },
			{ context: createMockApiContext({ auth: adminAuth, services }) },
		)
		expect(result.commitTrackingEnabled).toBe(true)
		expect(result.prTrackingEnabled).toBe(true)

		const [row] = await db.select().from(organizationSettings).limit(1)
		expect(row?.commit_tracking_enabled).toBe(true)
		expect(row?.pr_tracking_enabled).toBe(true)
	})

	// ==================== Per-User Git Tracking (Advanced Metrics opt-in) ====================

	// The row-absent case is the one that governs a fresh member: no user_settings row is written
	// until they change a setting, so the column default never runs for them and USER_DEFAULTS
	// decides. It read false before this and made the org opt-in collect nothing.
	test('daemon settings: org collection on and the member has no settings row => collection is on', async () => {
		const userId = getUniqueUserId()

		await db.update(organizationSettings).set({
			commit_tracking_enabled: true,
			pr_tracking_enabled: true,
		})

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{ context: createMockDaemonContext({ auth: makeDaemonAuth(userId), services }) },
		)

		expect(result.commitTrackingEnabled).toBe(true)
		expect(result.prTrackingEnabled).toBe(true)
	})

	test('daemon settings: org collection on but the member is excluded => collection stays off', async () => {
		const userId = getUniqueUserId()

		await db.update(organizationSettings).set({
			commit_tracking_enabled: true,
			pr_tracking_enabled: true,
		})
		await db.insert(userSettings).values({
			user_id: userId,
			metrics_advanced_enabled: false,
		})

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{ context: createMockDaemonContext({ auth: makeDaemonAuth(userId), services }) },
		)

		expect(result.commitTrackingEnabled).toBe(false)
		// Pull request tracking is org-wide: the member exclusion does not apply.
		expect(result.prTrackingEnabled).toBe(true)
	})

	test('a settings row created by an ordinary user-facing update collects by default', async () => {
		const userId = getUniqueUserId()

		await db.update(organizationSettings).set({
			commit_tracking_enabled: true,
			pr_tracking_enabled: true,
		})

		// The user-facing upsert does not mention metrics_advanced_enabled, so the row it inserts
		// takes the column default — which is the half of default-on that lives in the schema.
		await call(
			updateUserSettingsProcedure,
			{ theme: 'monokai' },
			{ context: createMockApiContext({ auth: makeUserAuth(userId), services }) },
		)

		const [row] = await db.select().from(userSettings).where(eq(userSettings.user_id, userId))
		expect(row?.metrics_advanced_enabled).toBe(true)

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{ context: createMockDaemonContext({ auth: makeDaemonAuth(userId), services }) },
		)
		expect(result.commitTrackingEnabled).toBe(true)
	})

	test('setMetricsAdvancedEnabled opts a member in; daemon collection follows org && user', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		await Effect.runPromise(seedIdentity(db, { users: [{ id: userId }], memberships: [{ user: userId }] }))

		await db.update(organizationSettings).set({
			commit_tracking_enabled: true,
			pr_tracking_enabled: true,
		})

		const setResult = await call(
			setAdminUserMetricsAdvancedProcedure,
			{ userId, enabled: true },
			{ context: createMockApiContext({ auth: adminAuth, services }) },
		)
		expect(setResult).toEqual({ userId, metricsAdvancedEnabled: true })

		const daemonOn = await call(
			daemonGetSettingsProcedure,
			{},
			{ context: createMockDaemonContext({ auth: makeDaemonAuth(userId), services }) },
		)
		expect(daemonOn.commitTrackingEnabled).toBe(true)
		expect(daemonOn.prTrackingEnabled).toBe(true)

		// Opting back out stops collection again
		await call(
			setAdminUserMetricsAdvancedProcedure,
			{ userId, enabled: false },
			{ context: createMockApiContext({ auth: adminAuth, services }) },
		)
		const daemonOff = await call(
			daemonGetSettingsProcedure,
			{},
			{ context: createMockDaemonContext({ auth: makeDaemonAuth(userId), services }) },
		)
		expect(daemonOff.commitTrackingEnabled).toBe(false)
		// Pull request tracking is org-wide: the member exclusion does not apply.
		expect(daemonOff.prTrackingEnabled).toBe(true)
	})

	// The org gate is the sole thing under test here: with the member term now defaulting true,
	// there is no per-user opt-in left to set up, so a member who has made no choice is the
	// interesting case — the org flag alone has to hold the line.
	test('org collection off => collection stays off however the member stands', async () => {
		const userId = getUniqueUserId()

		const result = await call(
			daemonGetSettingsProcedure,
			{},
			{ context: createMockDaemonContext({ auth: makeDaemonAuth(userId), services }) },
		)
		expect(result.commitTrackingEnabled).toBe(false)
		expect(result.prTrackingEnabled).toBe(false)
	})

	// The openlayer-ui terminal launcher arms the trailer stamper off auth.user.settings.get's
	// orgSettings.commitTrackingEnabled — it injects OPENLAYER_COMMIT_TRACKING and the
	// GIT_CONFIG_* hooks path into the PTY. If that value were the raw org flag, an excluded
	// member would still get openlayer-Session trailers written into their commit messages,
	// contradicting the exclusion the settings copy promises.
	test('user settings GET reports collection off for an excluded member', async () => {
		const userId = getUniqueUserId()
		const userAuth = makeUserAuth(userId)

		await db.update(organizationSettings).set({
			commit_tracking_enabled: true,
			pr_tracking_enabled: true,
		})

		// No settings row yet: the member has made no choice, so collection is on.
		const beforeExclusion = await call(
			getUserSettingsProcedure,
			{},
			{ context: createMockApiContext({ auth: userAuth, services }) },
		)
		expect(beforeExclusion.orgSettings.commitTrackingEnabled).toBe(true)

		await db.insert(userSettings).values({
			user_id: userId,
			metrics_advanced_enabled: false,
		})

		const afterExclusion = await call(
			getUserSettingsProcedure,
			{},
			{ context: createMockApiContext({ auth: userAuth, services }) },
		)
		expect(afterExclusion.orgSettings.commitTrackingEnabled).toBe(false)

		// The user-facing UPDATE returns the same effective value — the launcher reads whichever
		// response it holds, so the two must not disagree.
		const afterUpdate = await call(
			updateUserSettingsProcedure,
			{ theme: 'monokai' },
			{ context: createMockApiContext({ auth: userAuth, services }) },
		)
		expect(afterUpdate.orgSettings.commitTrackingEnabled).toBe(false)
	})

	test('setMetricsAdvancedEnabled rejects a user who is not a member', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)

		await expect(
			call(
				setAdminUserMetricsAdvancedProcedure,
				{ userId: 'user_not_a_member', enabled: true },
				{
					context: createMockApiContext({
						auth: adminAuth,
						services,
					}),
				},
			),
		).rejects.toMatchObject({ code: 'USER_NOT_FOUND' })
	})

	test('user-facing settings updates do not clobber the admin-owned advanced metrics flag', async () => {
		const userId = getUniqueUserId()
		const adminAuth = makeAdminAuth(userId)
		const userAuth = makeUserAuth(userId)

		await Effect.runPromise(seedIdentity(db, { users: [{ id: userId }], memberships: [{ user: userId }] }))

		// Exclude the member. `false` is the direction that can actually be clobbered now that the
		// column defaults true — asserting an admin-set `true` survives would pass on the default
		// alone.
		await call(
			setAdminUserMetricsAdvancedProcedure,
			{ userId, enabled: false },
			{ context: createMockApiContext({ auth: adminAuth, services }) },
		)

		// The user updates their own settings; the flag is not part of the user contract
		await call(
			updateUserSettingsProcedure,
			{ theme: 'dracula' },
			{ context: createMockApiContext({ auth: userAuth, services }) },
		)

		const [row] = await db.select().from(userSettings).where(eq(userSettings.user_id, userId)).limit(1)
		expect(row?.metrics_advanced_enabled).toBe(false)
		expect(row?.theme).toBe('dracula')
	})

	test('sync v2 endpoints are allowed without stored policy', async () => {
		const userId = getUniqueUserId()
		const userAuth = makeUserAuth(userId)

		const result = await call(
			syncV2SessionsProcedure,
			{ limit: 10 },
			{
				context: createMockApiContext({
					auth: userAuth,
					services,
				}),
			},
		)

		expect(result.rows).toEqual([])
	})
})
