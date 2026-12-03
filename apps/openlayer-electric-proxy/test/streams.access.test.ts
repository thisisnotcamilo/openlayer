import { createServer, type Server } from 'node:http'

import { sessionRepositories } from '@openlayer/db/tables/session-repositories'
import {
	type AccessPrincipal,
	seedTaskAccessWorld,
	type TaskAccessWorld,
} from '@openlayer/test-fixtures/task-access-world'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { AppConfig, SimpleAuthContext } from '../src/app-config'
import { createTestAppRuntime } from '../src/lib/effect/runtime'
import { createStreamsApp } from '../src/routes/streams'
import { createElectricTestContext, type ElectricTestContext } from './fixtures'

type UpstreamRequest = { method: string; url: string; body: string }

describe('durable stream access', () => {
	let ctx: ElectricTestContext
	let world: TaskAccessWorld
	let upstream: Server
	let upstreamOrigin: string
	let upstreamRequests: UpstreamRequest[] = []

	beforeAll(async () => {
		ctx = await createElectricTestContext({ resetDatabase: false })
		world = await seedTaskAccessWorld(ctx.db)
		upstream = createServer((request, response) => {
			const chunks: Buffer[] = []
			request.on('data', (chunk: Buffer) => chunks.push(chunk))
			request.on('end', () => {
				upstreamRequests.push({
					method: request.method ?? 'GET',
					url: request.url ?? '',
					body: Buffer.concat(chunks).toString('utf8'),
				})
				response.writeHead(200, { 'content-type': 'application/json' })
				response.end('{"ok":true}')
			})
		})
		await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
		const address = upstream.address()
		if (!address || typeof address === 'string') throw new Error('Expected upstream TCP address')
		upstreamOrigin = `http://127.0.0.1:${address.port}`
	}, 60_000)

	afterAll(async () => {
		await new Promise<void>((resolve, reject) => upstream.close((error) => (error ? reject(error) : resolve())))
		await ctx?.shutdown()
	})

	/** Sends one request as a browser user, or as a daemon when `hostId` is given. */
	async function send(
		auth: { principal: AccessPrincipal; hostId?: string },
		path: string,
		init?: RequestInit,
		origin = upstreamOrigin,
	) {
		upstreamRequests = []
		const effectRuntime = createTestAppRuntime({
			electricShapeUrl: 'http://electric.invalid',
			durableStreamsOrigin: origin,
		})
		const authContext: SimpleAuthContext = { userId: world.users[auth.principal], hostId: auth.hostId }
		const config: AppConfig = {
			electricShapeUrl: 'http://electric.invalid',
			durableStreamsOrigin: origin,
			testAuthContext: authContext,
			effectRuntime,
			db: ctx.db as AppConfig['db'],
		}
		try {
			return await createStreamsApp(config).request(path, init)
		} finally {
			await effectRuntime.dispose()
		}
	}

	const write = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"event":"daemon"}' }

	describe('session streams', () => {
		const privatePath = () => `/sessions/${world.privateTask.sessionId}`

		it.each<[AccessPrincipal, number]>([
			['owner', 200],
			['viewer', 200],
			['prompter', 200],
			['outsider', 403],
		])('lets the %s read the private session: %i', async (principal, status) => {
			expect((await send({ principal }, `${privatePath()}?live=sse&offset=42`)).status).toBe(status)
			expect(upstreamRequests.map((request) => request.url)).toEqual(
				status === 200 ? [`/v1/stream${privatePath()}?live=sse&offset=42`] : [],
			)
		})

		it('lets every member read a team-shared session', async () => {
			expect((await send({ principal: 'outsider' }, `/sessions/${world.teamTask.sessionId}`)).status).toBe(200)
		})

		it('accepts writes only from the daemon running the session for its creator', async () => {
			expect((await send({ principal: 'owner', hostId: world.ownerHostId }, privatePath(), write)).status).toBe(
				200,
			)
			expect(upstreamRequests).toEqual([
				{ method: 'POST', url: `/v1/stream${privatePath()}`, body: '{"event":"daemon"}' },
			])
		})

		it.each<[string, { principal: AccessPrincipal; hostId?: string }]>([
			['the owner in a browser', { principal: 'owner' }],
			[
				"the owner's daemon on another host",
				{ principal: 'owner', hostId: '019f49dc-71fd-7352-99e7-000000000001' },
			],
			["a prompter's daemon on its own host", { principal: 'prompter', hostId: 'prompter-host' }],
			["a prompter's daemon claiming the owner's host", { principal: 'prompter', hostId: 'owner-host' }],
			["an outsider's daemon", { principal: 'outsider', hostId: 'owner-host' }],
		])('refuses writes from %s', async (_, auth) => {
			const hostId =
				auth.hostId === 'owner-host'
					? world.ownerHostId
					: auth.hostId === 'prompter-host'
						? world.prompterHostId
						: auth.hostId
			expect((await send({ ...auth, hostId }, privatePath(), write)).status).toBe(403)
			expect(upstreamRequests).toEqual([])
		})
	})

	describe.each(['diff-files', 'diff-patches', 'diff-file-versions'])('task %s streams', (stream) => {
		const pathFor = (taskId: string) => `/tasks/${taskId}/${stream}`

		it.each<[AccessPrincipal, number]>([
			['owner', 200],
			['viewer', 200],
			['prompter', 200],
			['outsider', 403],
		])('lets the %s read the private task: %i', async (principal, status) => {
			const path = pathFor(world.privateTask.taskId)
			expect((await send({ principal }, `${path}?live=sse&offset=42`)).status).toBe(status)
			expect(upstreamRequests.map((request) => request.url)).toEqual(
				status === 200 ? [`/v1/stream${path}?live=sse&offset=42`] : [],
			)
		})

		it('lets every member read a team-shared task', async () => {
			expect((await send({ principal: 'outsider' }, pathFor(world.teamTask.taskId))).status).toBe(200)
		})

		it("accepts the daemon running one of the task's sessions, including the empty PUT that creates a stream", async () => {
			const path = pathFor(world.privateTask.taskId)
			const daemon = { principal: 'owner' as const, hostId: world.ownerHostId }
			expect((await send(daemon, path, write)).status).toBe(200)
			const create = { method: 'PUT', headers: { 'content-length': '0', 'content-type': 'application/json' } }
			expect((await send(daemon, path, create)).status).toBe(200)
			expect(upstreamRequests).toEqual([{ method: 'PUT', url: `/v1/stream${path}`, body: '' }])
		})

		it('refuses writes from a browser and from daemons that run none of the task sessions', async () => {
			const path = pathFor(world.privateTask.taskId)
			expect((await send({ principal: 'owner' }, path, write)).status).toBe(403)
			expect((await send({ principal: 'prompter', hostId: world.prompterHostId }, path, write)).status).toBe(403)
			expect((await send({ principal: 'outsider', hostId: world.ownerHostId }, path, write)).status).toBe(403)
		})

		it('rejects an invalid task id before any lookup', async () => {
			expect((await send({ principal: 'owner' }, `/tasks/not-a-uuid/${stream}`)).status).toBe(400)
		})
	})

	describe('pull request status streams', () => {
		const pathFor = (branch: string, repo = world.repoFullName) =>
			`/github/repos/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}/pr-status`

		it.each<[AccessPrincipal, number]>([
			['owner', 200],
			['viewer', 200],
			['prompter', 200],
			['outsider', 403],
		])("lets the %s read a private task's branch: %i", async (principal, status) => {
			expect((await send({ principal }, `${pathFor(world.privateBranch)}?live=sse`)).status).toBe(status)
		})

		it('round-trips repo and branch segments that contain a slash, with the query string', async () => {
			await send({ principal: 'viewer' }, `${pathFor(world.privateBranch)}?live=sse&offset=42`)
			expect(upstreamRequests.map((request) => request.url)).toEqual([
				`/v1/stream${pathFor(world.privateBranch)}?live=sse&offset=42`,
			])
		})

		it('matches the repository name case-insensitively', async () => {
			const path = pathFor(world.privateBranch, world.repoFullName.toUpperCase())
			expect((await send({ principal: 'viewer' }, path)).status).toBe(200)
		})

		it('lets every member read a team-shared branch', async () => {
			expect((await send({ principal: 'outsider' }, pathFor(world.teamBranch))).status).toBe(200)
		})

		it('treats a recorded pull request like an observed branch', async () => {
			const path = pathFor(`recorded-${world.privateBranch}`)
			expect((await send({ principal: 'viewer' }, path)).status).toBe(200)
			expect((await send({ principal: 'outsider' }, path)).status).toBe(403)
		})

		it("keeps a private task's pull request private when a team session works on the same branch", async () => {
			const branch = `recorded-${world.privateBranch}`
			await ctx.db.insert(sessionRepositories).values({
				session_id: world.teamTask.sessionId,
				task_id: world.teamTask.taskId,
				host_id: world.ownerHostId,
				local_path: '/team/checkout',
				repo_full_name: world.repoFullName,
				branch,
			})
			expect((await send({ principal: 'outsider' }, pathFor(branch))).status).toBe(403)
			expect((await send({ principal: 'viewer' }, pathFor(branch))).status).toBe(200)
		})

		it('refuses a branch no visible task or session worked on', async () => {
			expect((await send({ principal: 'owner' }, pathFor('never-seen'))).status).toBe(403)
		})

		it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses %s from browsers and daemons', async (method) => {
			const path = pathFor(world.privateBranch)
			expect((await send({ principal: 'owner' }, path, { method })).status).toBe(403)
			expect((await send({ principal: 'owner', hostId: world.ownerHostId }, path, { method })).status).toBe(403)
		})
	})

	it('maps an unreachable upstream to 502 rather than an auth response', async () => {
		const response = await send(
			{ principal: 'owner' },
			`/tasks/${world.privateTask.taskId}/diff-files`,
			undefined,
			'http://127.0.0.1:1',
		)
		expect(response.status).toBe(502)
		expect(await response.json()).toEqual({ error: 'Unable to connect to Durable Streams server' })
	})
})
