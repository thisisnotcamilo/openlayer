import { randomUUID } from 'node:crypto'

import { agentCommandDiscoveryRequests } from '@openlayer/db/tables/agent-command-discovery-requests'
import { providerLoginRequests } from '@openlayer/db/tables/provider-login-requests'
import { taskWorkspaceSetupForHost } from '@openlayer/db/tables/task-workspace-setup-for-host'
import {
	type AccessPrincipal,
	seedTaskAccessWorld,
	type TaskAccessWorld,
} from '@openlayer/test-fixtures/task-access-world'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createElectricTestContext, type ElectricTestContext, type ProxyServer, readShape } from './fixtures'

type Host = 'owner' | 'prompter'

describe('daemon credentials through the proxy', () => {
	let ctx: ElectricTestContext
	let world: TaskAccessWorld
	let loginRequestId: string

	const daemon = (principal: AccessPrincipal, host: Host): ProxyServer =>
		ctx.createProxyServer({
			user: { userId: world.users[principal], displayName: principal },
			hostId: host === 'owner' ? world.ownerHostId : world.prompterHostId,
			key: `daemon-${principal}-${host}-${world.users[principal]}`,
		})

	beforeAll(async () => {
		ctx = await createElectricTestContext()
		world = await seedTaskAccessWorld(ctx.db)
		const [login] = await ctx.db
			.insert(providerLoginRequests)
			.values({
				user_id: world.users.owner,
				host_id: world.ownerHostId,
				provider: 'claude',
				user_code: 'OWNER-CODE',
				url: 'https://claude.ai/device',
				expires_at: BigInt(Date.now() + 600_000),
			})
			.returning({ id: providerLoginRequests.id })
		loginRequestId = login!.id
		await ctx.db
			.insert(agentCommandDiscoveryRequests)
			.values({ user_id: world.users.owner, host_id: world.ownerHostId, workspace_path: '/owner/private-repo' })
	}, 60_000)

	afterAll(async () => {
		await ctx?.shutdown()
	})

	describe('/v2/daemon/provider-login-requests', () => {
		test("delivers a login request to its user's daemon on its host", async () => {
			const rows = await readShape(daemon('owner', 'owner'), '/v2/daemon/provider-login-requests')
			expect(rows.map((row) => row.id)).toContain(loginRequestId)
		})

		test("hides a login request and its device code from another user's daemon on the same host", async () => {
			const rows = await readShape(daemon('prompter', 'owner'), '/v2/daemon/provider-login-requests')
			expect(rows.map((row) => row.id)).not.toContain(loginRequestId)
			expect(rows.map((row) => row.user_code)).not.toContain('OWNER-CODE')
		})
	})

	describe('/v2/daemon/agent-command-discovery-requests', () => {
		test.each<[AccessPrincipal, Host, boolean]>([
			['owner', 'owner', true],
			['prompter', 'owner', false],
		])("shows the owner's discovery request to the %s daemon on the %s host: %s", async (principal, host, seen) => {
			const rows = await readShape(daemon(principal, host), '/v2/daemon/agent-command-discovery-requests')
			const paths = rows.map((row) => row.workspace_path)
			if (seen) expect(paths).toContain('/owner/private-repo')
			else expect(paths).not.toContain('/owner/private-repo')
		})
	})

	describe('/v2/daemon/workspace-setup', () => {
		test("runs setup on the prompter's host only for tasks the prompter can prompt", async () => {
			// Given setup rows on the prompter's host for a task they can prompt (edit grant) and one they can only read (team read)
			const [promptable, readable] = await ctx.db
				.insert(taskWorkspaceSetupForHost)
				.values(
					[world.privateTask.taskId, world.teamTask.taskId].map((taskId) => ({
						task_id: taskId,
						host_id: world.prompterHostId,
						workspace_setup_state: { specVersion: 1, repos: [] },
					})),
				)
				.returning({ id: taskWorkspaceSetupForHost.id })

			// When the prompter's daemon reads its setup rows
			const ids = (await readShape(daemon('prompter', 'prompter'), '/v2/daemon/workspace-setup')).map(
				(row) => row.id,
			)
			await ctx.db
				.delete(taskWorkspaceSetupForHost)
				.where(eq(taskWorkspaceSetupForHost.host_id, world.prompterHostId))

			// Then it gets the promptable task's row and never the read-only one, whose setup command it would run
			expect(ids).toContain(promptable!.id)
			expect(ids).not.toContain(readable!.id)
		})
	})

	test("gives a daemon its user's sessions on its own host and none from the user's other host", async () => {
		// Given the owner has one session on this host and one on a second host of theirs
		const [here, elsewhere] = await Promise.all(
			[world.ownerHostId, randomUUID()].map((hostId) =>
				ctx.seedSession({
					resource_owner_user_id: world.users.owner,
					created_by: world.users.owner,
					working_directory: '/owner/two-hosts',
					status: 'draft',
					host_id: hostId,
				}),
			),
		)

		// When the owner's daemon on this host reads its session shape
		const ids = (await readShape(daemon('owner', 'owner'), `/v1/sessions/${world.ownerHostId}`)).map(
			(row) => row.id,
		)

		// Then it gets this host's session and never the other host's, which it would sync and clean up
		expect(ids).toContain(here!.id)
		expect(ids).not.toContain(elsewhere!.id)
	})

	test.each([
		'/v2/sessions',
		'/v2/events',
		'/v2/tasks',
		'/v2/artifacts',
		'/v3/hosts',
		'/v3/session-hosts',
		'/v3/agent-slash-commands',
	])('refuses a daemon credential on the user shape %s', async (path) => {
		const response = await fetch(`http://127.0.0.1:${daemon('owner', 'owner').port}${path}?offset=-1`)
		await response.body?.cancel()
		expect(response.status).toBe(403)
	})

	test("limits a daemon's tasks to those it runs a session of or set up a workspace for", async () => {
		const rows = await readShape(daemon('prompter', 'prompter'), '/v1/tasks')
		const ids = rows.map((row) => row.id)
		expect(ids).not.toContain(world.privateTask.taskId)
		expect(ids).not.toContain(world.teamTask.taskId)
		const ownerRows = await readShape(daemon('owner', 'owner'), '/v1/tasks')
		expect(ownerRows.map((row) => row.id)).toEqual(
			expect.arrayContaining([world.privateTask.taskId, world.teamTask.taskId]),
		)
	})
})
