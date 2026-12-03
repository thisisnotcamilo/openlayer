import { randomUUID } from 'node:crypto'
import { once } from 'node:events'

import { serve } from '@hono/node-server'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { makeIdentity } from '@openlayer/identity'
import type { IdentityDatabase } from '@openlayer/identity/authenticate'
import { FakeIdentityProvider, mintCredential, seedIdentity } from '@openlayer/identity/testing'
import { getExternalTestServicesConfig } from '@openlayer/test-fixtures/external-test-services'
import { Effect } from 'effect'

import { makeProxyRuntimeConfig } from '../src/lib/effect/proxy-runtime-config.service'
import { createAppRuntime, makeAppLayer } from '../src/lib/effect/runtime'
import type { DbClient } from '../src/lib/queries'
import { createApp } from '../src/server'

export const durableStreamsOrigin = getExternalTestServicesConfig().durableStreamsOrigin

/** A task `owner` owns and shares with `invitee` (edit, so an invitation lets them prompt) and `viewer` (read). */
export async function seedSharedDraftTask(db: DbClient): Promise<string> {
	const [task] = await db
		.insert(tasks)
		.values({ name: 'Shared draft task', resource_owner_user_id: 'owner', created_by: 'owner' })
		.returning({ id: tasks.id })
	if (!task) throw new Error('task not seeded')
	await db.insert(taskUserAcl).values(
		(['invitee', 'viewer'] as const).map((subject) => ({
			task_id: task.id,
			subject_user_id: subject,
			resource_owner_user_id: 'owner',
			permission_level: subject === 'invitee' ? ('edit' as const) : ('read' as const),
			granted_by: 'owner',
		})),
	)
	return task.id
}

/** The proxy authenticating real ledger sessions against the test database. */
export async function startAuthenticatedProxy(db: DbClient, upstream: string) {
	const runtime = createAppRuntime(
		makeAppLayer({
			proxyRuntimeConfig: makeProxyRuntimeConfig({
				electricShapeUrl: 'http://127.0.0.1:1/v1/shape',
				durableStreamsOrigin: upstream,
			}),
		}),
	)
	const app = createApp({
		db,
		effectRuntime: runtime,
		electricShapeUrl: 'http://127.0.0.1:1/v1/shape',
		durableStreamsOrigin: upstream,
	})
	const requests: { method: string; url: URL; token: string | null }[] = []
	const server = serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch: (request) => {
			requests.push({
				method: request.method,
				url: new URL(request.url),
				token: request.headers.get('authorization'),
			})
			return app.fetch(request)
		},
	})
	if (!server.listening) await once(server, 'listening')
	const address = server.address()
	if (!address || typeof address === 'string') throw new Error('No proxy port')

	const identityDb = db as unknown as IdentityDatabase
	const identity = makeIdentity({ db: identityDb, identityProvider: new FakeIdentityProvider() })
	const members = new Set<string>()
	/** Seeds the user and its active membership once. */
	const ensureMember = async (userId: string) => {
		if (members.has(userId)) return
		await Effect.runPromise(seedIdentity(identityDb, { users: [{ id: userId }], memberships: [{ user: 0 }] }))
		members.add(userId)
	}

	return {
		origin: `http://127.0.0.1:${address.port}`,
		requests,
		/** A new session of the user; `ended` is one its user has signed out. */
		token: async (userId: string, state: 'active' | 'ended' = 'active') => {
			await ensureMember(userId)
			const session = await Effect.runPromise(mintCredential(identityDb, { kind: 'session', userId }))
			if (state === 'ended') {
				await Effect.runPromise(
					identity.sessions.end({ userId, sessionId: session.credentialId, postLogoutRedirectUri: null }),
				)
			}
			return session.token
		},
		/** A daemon credential of the user, bound to a host. */
		daemonToken: async (userId: string) => {
			await ensureMember(userId)
			const daemon = await Effect.runPromise(
				mintCredential(identityDb, { kind: 'daemon', userId, hostId: randomUUID() }),
			)
			return daemon.token
		},
		stop: async () => {
			await runtime.dispose()
			if ('closeAllConnections' in server) server.closeAllConnections()
			await new Promise<void>((resolve) => server.close(() => resolve()))
		},
	}
}

export async function startStorageRecorder(upstream?: string) {
	const requests: { method: string; path: string; headers: Headers; body: Uint8Array }[] = []
	const server = serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch: async (request) => {
			const url = new URL(request.url)
			const body = new Uint8Array(await request.arrayBuffer())
			requests.push({ method: request.method, path: url.pathname, headers: request.headers, body })
			if (!upstream) return new Response(request.method === 'HEAD' ? null : body, { status: 200 })
			if (!url.pathname.startsWith('/durable-streams/')) return new Response(null, { status: 400 })
			const response = await fetch(`${upstream}${url.pathname.slice('/durable-streams'.length)}${url.search}`, {
				method: request.method,
				headers: request.headers,
				body: request.method === 'GET' || request.method === 'HEAD' ? undefined : body,
			})
			if (request.method === 'GET' || request.method === 'HEAD') return response
			const responseBody = [204, 205, 304].includes(response.status) ? null : await response.arrayBuffer()
			return new Response(responseBody, { status: response.status, headers: response.headers })
		},
	})
	if (!server.listening) await once(server, 'listening')
	const address = server.address()
	if (!address || typeof address === 'string') throw new Error('No recorder port')
	return {
		origin: `http://127.0.0.1:${address.port}/durable-streams`,
		requests,
		stop: async () => {
			if ('closeAllConnections' in server) server.closeAllConnections()
			await new Promise<void>((resolve) => server.close(() => resolve()))
		},
	}
}
