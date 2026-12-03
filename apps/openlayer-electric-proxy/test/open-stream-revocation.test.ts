import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'

import { serve } from '@hono/node-server'
import { organizationMemberships } from '@openlayer/db/tables/organization-memberships'
import { pullRequests } from '@openlayer/db/tables/pull-requests'
import { sessions } from '@openlayer/db/tables/sessions'
import { taskOrganizationAcl } from '@openlayer/db/tables/task-organization-acl'
import { taskUserAcl } from '@openlayer/db/tables/task-user-acl'
import { tasks } from '@openlayer/db/tables/tasks'
import { makeIdentity } from '@openlayer/identity'
import { FakeIdentityProvider, mintCredential, seedIdentity } from '@openlayer/identity/testing'
import {
	RESPONSE_EDITOR_DOCUMENT_ID,
	responseEditorCollaborationBasePath,
} from '@openlayer/streams/response-editor-collaboration'
import {
	formatPostgresDatabaseUrl,
	getExternalTestServicesConfig,
} from '@openlayer/test-fixtures/external-test-services'
import { eq } from 'drizzle-orm'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { Effect } from 'effect'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { awaitText, createProvider } from '../../../packages/y-durable-streams/test/fixtures'
import { createApp } from '../src/server'
import { type AppRuntime, createTestAppRuntime } from '../src/testing'
import { requireExternalTestServices } from './utils/external-test-services'
import { migrationsFolder } from './utils/postgres'

await requireExternalTestServices()

const REAUTHENTICATION_INTERVAL_MS = 100
// Each event is appended this long after the previous step, so every one lands past the re-check bound.
const APPEND_SPACING_MS = 3 * REAUTHENTICATION_INTERVAL_MS
const STREAM_END_DEADLINE_MS = 1_500
const EVENTS_AFTER_CHANGE = ['after-1', 'after-2', 'after-3']

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
const { durableStreamsOrigin } = getExternalTestServicesConfig()

let admin: postgres.Sql
let client: postgres.Sql
let databaseName: string
let db: PostgresJsDatabase
let runtime: AppRuntime
let proxy: ReturnType<typeof serve>
let proxyOrigin: string

beforeAll(async () => {
	const config = getExternalTestServicesConfig()
	databaseName = `proxy_open_stream_${randomUUID().replaceAll('-', '').slice(0, 12)}`
	admin = postgres(config.postgresAdminUrl, { max: 1, onnotice: () => {} })
	await admin.unsafe(`CREATE DATABASE "${databaseName}"`)
	client = postgres(formatPostgresDatabaseUrl(config, databaseName), { max: 5, onnotice: () => {} })
	db = drizzle(client)
	await db.execute('CREATE SCHEMA IF NOT EXISTS "drizzle"')
	await migrate(db, { migrationsFolder })

	runtime = createTestAppRuntime({ electricShapeUrl: 'http://electric.invalid', durableStreamsOrigin })
	const app = createApp({
		electricShapeUrl: 'http://electric.invalid',
		durableStreamsOrigin,
		effectRuntime: runtime,
		db,
		reauthenticationIntervalMs: REAUTHENTICATION_INTERVAL_MS,
	})
	proxy = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
	if (!proxy.listening) await once(proxy, 'listening')
	const address = proxy.address()
	if (!address || typeof address === 'string') throw new Error('Expected the proxy to listen on a TCP port')
	proxyOrigin = `http://127.0.0.1:${address.port}`
}, 60_000)

afterAll(async () => {
	proxy?.close()
	await runtime?.dispose()
	await client?.end({ timeout: 5 })
	await admin?.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
	await admin?.end({ timeout: 5 })
}, 30_000)

type Credential = Awaited<ReturnType<typeof mintCredentialFor>>
type Member = { userId: string; session: Credential; daemon: Credential; daemonHostId: string }

function mintCredentialFor(userId: string, kind: 'session' | 'daemon', hostId = `host-${randomUUID()}`) {
	return run(kind === 'session' ? mintCredential(db, { kind, userId }) : mintCredential(db, { kind, userId, hostId }))
}

async function seedMember(): Promise<Member> {
	const { userIds } = await run(seedIdentity(db, { users: [{}], memberships: [{ user: 0 }] }))
	const userId = userIds[0]!
	const daemonHostId = `host-${randomUUID()}`
	return {
		userId,
		session: await mintCredentialFor(userId, 'session'),
		daemon: await mintCredentialFor(userId, 'daemon', daemonHostId),
		daemonHostId,
	}
}

async function createUpstreamStream(streamPath: string, proxyPath: string) {
	const upstreamUrl = `${durableStreamsOrigin}/v1/stream/${streamPath}`
	const created = await fetch(upstreamUrl, {
		method: 'PUT',
		headers: { 'content-type': 'application/json', 'content-length': '0' },
	})
	expect(created.status).toBe(201)
	return {
		proxyPath,
		append: async (name: string) => {
			const appended = await fetch(upstreamUrl, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify([{ name }]),
			})
			expect(appended.status).toBe(204)
		},
		delete: () => fetch(upstreamUrl, { method: 'DELETE' }),
	}
}

async function createTask(ownerUserId: string) {
	const [task] = await db
		.insert(tasks)
		.values({ name: 'Revocation task', resource_owner_user_id: ownerUserId, created_by: ownerUserId })
		.returning({ id: tasks.id })
	return task!.id
}

/** The owner's daemon reads a task's diff stream only while it runs one of the task's sessions. */
async function createTaskDiffStream(owner: Member) {
	const taskId = await createTask(owner.userId)
	await db.insert(sessions).values({
		task_id: taskId,
		resource_owner_user_id: owner.userId,
		created_by: owner.userId,
		host_id: owner.daemonHostId,
		working_directory: '/tmp',
		status: 'running',
	})
	return createUpstreamStream(`tasks/${taskId}/diff-files`, `/v2/streams/tasks/${taskId}/diff-files`)
}

/** Reads a durable-streams SSE body and reports the `name` of each message in every `data` event. */
async function readDataEvents(body: ReadableStream<Uint8Array>, onMessage: (name: string) => void) {
	const reader = body.getReader()
	const decoder = new TextDecoder()
	let pending = ''
	for (;;) {
		const { done, value } = await reader.read()
		if (done) return
		pending += decoder.decode(value, { stream: true })
		const blocks = pending.split('\n\n')
		pending = blocks.pop() ?? ''
		for (const block of blocks) {
			const lines = block.split('\n')
			if (!lines.includes('event: data')) continue
			const data = lines
				.filter((line) => line.startsWith('data:'))
				.map((line) => line.slice('data:'.length))
				.join('\n')
			for (const message of JSON.parse(data) as Array<{ name: string }>) onMessage(message.name)
		}
	}
}

async function openLiveStream(path: string, headers: Record<string, string>) {
	const abort = new AbortController()
	const response = await fetch(`${proxyOrigin}${path}?offset=-1&live=sse`, { headers, signal: abort.signal })
	expect(response.status).toBe(200)
	const delivered: Array<string> = []
	const ended = readDataEvents(response.body!, (name) => delivered.push(name)).then(
		() => true,
		() => true,
	)
	return { delivered, ended, close: () => abort.abort() }
}

const changes: ReadonlyArray<{
	change: string
	credential: 'session' | 'daemon'
	apply: (member: Member) => Promise<unknown>
	expected: { newRequestStatus: number; deliveredAfterChange: Array<string>; streamEnded: boolean }
}> = [
	{
		change: 'nothing changes',
		credential: 'session',
		apply: async () => {},
		expected: { newRequestStatus: 200, deliveredAfterChange: EVENTS_AFTER_CHANGE, streamEnded: false },
	},
	{
		change: 'the session signs out',
		credential: 'session',
		apply: (member) =>
			run(
				makeIdentity({ db, identityProvider: new FakeIdentityProvider() }).sessions.end({
					userId: member.userId,
					sessionId: member.session.credentialId,
					postLogoutRedirectUri: null,
				}),
			),
		expected: { newRequestStatus: 401, deliveredAfterChange: [], streamEnded: true },
	},
	{
		change: 'an operator removes the membership',
		credential: 'session',
		apply: (member) =>
			run(
				makeIdentity({ db, identityProvider: new FakeIdentityProvider() }).directory.change(
					{ kind: 'operator', reason: 'open stream revocation test' },
					{ type: 'remove', userId: member.userId },
				),
			),
		expected: { newRequestStatus: 401, deliveredAfterChange: [], streamEnded: true },
	},
	{
		// Only the membership check can end this stream: the daemon credential itself is never revoked.
		change: 'the membership turns inactive while the daemon credential stays unrevoked',
		credential: 'daemon',
		apply: (member) =>
			db
				.update(organizationMemberships)
				.set({ status: 'inactive' })
				.where(eq(organizationMemberships.user_id, member.userId)),
		expected: { newRequestStatus: 401, deliveredAfterChange: [], streamEnded: true },
	},
]

describe('a live stream opened through the proxy before a credential change', () => {
	it.each(changes)('when $change', async ({ credential, apply, expected }) => {
		// Given a member's live SSE stream through the proxy that has delivered an event
		const member = await seedMember()
		const stream = await createTaskDiffStream(member)
		const live = await openLiveStream(stream.proxyPath, member[credential].headers)
		try {
			await stream.append('before')
			await vi.waitFor(() => expect(live.delivered).toEqual(['before']), { timeout: 5_000 })

			// When the change lands and events keep arriving upstream well past the re-check interval
			await apply(member)
			const newRequest = await fetch(`${proxyOrigin}${stream.proxyPath}?offset=-1`, {
				headers: member[credential].headers,
			})
			await newRequest.body?.cancel()
			for (const name of EVENTS_AFTER_CHANGE) {
				await sleep(APPEND_SPACING_MS)
				await stream.append(name)
			}
			const streamEnded = await Promise.race([live.ended, sleep(STREAM_END_DEADLINE_MS).then(() => false)])

			// Then a revoked or removed credential receives none of them and its stream ends, while a valid one keeps streaming
			expect({
				newRequestStatus: newRequest.status,
				deliveredAfterChange: live.delivered.slice(1),
				streamEnded,
			}).toEqual(expected)
		} finally {
			live.close()
			await stream.delete()
		}
	})
})

type SharedStream = 'task diff' | 'session' | 'pull request status'

const accessChanges: ReadonlyArray<{
	change: string
	stream: SharedStream
	share: 'member' | 'team'
}> = [
	{ change: "the owner revokes the member's grant", stream: 'task diff', share: 'member' },
	{ change: 'the owner removes the team share', stream: 'task diff', share: 'team' },
	{ change: "the owner revokes the member's grant", stream: 'session', share: 'member' },
	{ change: "the owner revokes the member's grant", stream: 'pull request status', share: 'member' },
	{ change: 'the owner removes the team share', stream: 'pull request status', share: 'team' },
]

describe('a live stream of a shared task opened before its sharing changes', () => {
	it.each(accessChanges)('ends the $stream stream when $change', async ({ stream: kind, share }) => {
		// Given a member reading a live stream of a task another member owns and shares with them
		const [owner, member] = [await seedMember(), await seedMember()]
		const taskId = await createTask(owner.userId)
		if (share === 'member') {
			await db.insert(taskUserAcl).values({
				task_id: taskId,
				subject_user_id: member.userId,
				resource_owner_user_id: owner.userId,
				permission_level: 'read',
				granted_by: owner.userId,
			})
		} else {
			await db.insert(taskOrganizationAcl).values({
				task_id: taskId,
				resource_owner_user_id: owner.userId,
				permission_level: 'read',
				granted_by: owner.userId,
			})
		}
		let stream: Awaited<ReturnType<typeof createUpstreamStream>>
		if (kind === 'session') {
			const [session] = await db
				.insert(sessions)
				.values({
					task_id: taskId,
					resource_owner_user_id: owner.userId,
					created_by: owner.userId,
					host_id: randomUUID(),
					working_directory: '/tmp',
					status: 'running',
				})
				.returning({ id: sessions.id })
			stream = await createUpstreamStream(`sessions/${session!.id}`, `/streams/sessions/${session!.id}`)
		} else if (kind === 'pull request status') {
			// The task recorded the pull request, so its readers read the branch's status stream.
			const repo = encodeURIComponent(`acme/widget-${randomUUID().slice(0, 8)}`)
			await db.insert(pullRequests).values({
				repo_full_name: decodeURIComponent(repo),
				number: 1,
				url: 'https://github.com/acme/widget/pull/1',
				title: 'Widget',
				state: 'open',
				head_ref: 'feature',
				task_id: taskId,
				resource_owner_user_id: owner.userId,
			})
			const path = `github/repos/${repo}/branches/feature/pr-status`
			stream = await createUpstreamStream(path, `/v2/streams/${path}`)
		} else {
			stream = await createUpstreamStream(`tasks/${taskId}/diff-files`, `/v2/streams/tasks/${taskId}/diff-files`)
		}
		const live = await openLiveStream(stream.proxyPath, member.session.headers)
		try {
			await stream.append('before')
			await vi.waitFor(() => expect(live.delivered).toEqual(['before']), { timeout: 5_000 })

			// When the owner takes the access away and events keep arriving upstream past the re-check interval
			if (share === 'member') await db.delete(taskUserAcl).where(eq(taskUserAcl.task_id, taskId))
			else await db.delete(taskOrganizationAcl).where(eq(taskOrganizationAcl.task_id, taskId))
			const newRequest = await fetch(`${proxyOrigin}${stream.proxyPath}?offset=-1`, {
				headers: member.session.headers,
			})
			await newRequest.body?.cancel()
			for (const name of EVENTS_AFTER_CHANGE) {
				await sleep(APPEND_SPACING_MS)
				await stream.append(name)
			}
			const streamEnded = await Promise.race([live.ended, sleep(STREAM_END_DEADLINE_MS).then(() => false)])

			// Then the member receives none of them, its stream ends, and a new request is refused
			expect({
				newRequestStatus: newRequest.status,
				deliveredAfterChange: live.delivered.slice(1),
				streamEnded,
			}).toEqual({
				newRequestStatus: 403,
				deliveredAfterChange: [],
				streamEnded: true,
			})
		} finally {
			live.close()
			await stream.delete()
		}
	})
})

describe('a live response draft of a shared session opened before its sharing changes', () => {
	it("ends the member's Yjs stream when the owner revokes the member's grant", async () => {
		// Given a member who reads the owner's response draft through a read grant on the task
		const [owner, member] = [await seedMember(), await seedMember()]
		const taskId = await createTask(owner.userId)
		await db.insert(taskUserAcl).values({
			task_id: taskId,
			subject_user_id: member.userId,
			resource_owner_user_id: owner.userId,
			permission_level: 'read',
			granted_by: owner.userId,
		})
		const [session] = await db
			.insert(sessions)
			.values({
				task_id: taskId,
				resource_owner_user_id: owner.userId,
				created_by: owner.userId,
				host_id: randomUUID(),
				working_directory: '/tmp',
				status: 'ready_for_input',
			})
			.returning({ id: sessions.id })
		const baseUrl = `${proxyOrigin}${responseEditorCollaborationBasePath({ sessionId: session!.id })}`
		const writer = createProvider(baseUrl, RESPONSE_EDITOR_DOCUMENT_ID, { headers: owner.session.headers })
		const reader = createProvider(baseUrl, RESPONSE_EDITOR_DOCUMENT_ID, {
			contentAccess: 'read-only',
			headers: member.session.headers,
		})
		const accessLost = new Promise<boolean>((resolve) =>
			reader.provider.on('access', (access) => {
				if (access === 'access-lost') resolve(true)
			}),
		)
		try {
			await writer.provider.connect()
			await reader.provider.connect()
			writer.doc.getText('text').insert(0, 'before')
			await writer.provider.flush()
			await Effect.runPromise(awaitText(reader.doc, 'before'))

			// When the owner revokes the grant and keeps editing past the re-check interval
			await db.delete(taskUserAcl).where(eq(taskUserAcl.task_id, taskId))
			for (const name of EVENTS_AFTER_CHANGE) {
				await sleep(APPEND_SPACING_MS)
				writer.doc.getText('text').insert(writer.doc.getText('text').length, ` ${name}`)
				await writer.provider.flush()
			}
			const lost = await Promise.race([accessLost, sleep(STREAM_END_DEADLINE_MS).then(() => false)])
			const newRequest = await fetch(`${baseUrl}/docs/${RESPONSE_EDITOR_DOCUMENT_ID}?offset=-1`, {
				headers: member.session.headers,
			})
			await newRequest.body?.cancel()

			// Then the member sees none of the later edits, loses access, and a new read is refused
			expect({
				readerText: reader.doc.getText('text').toString(),
				accessLost: lost,
				newRequestStatus: newRequest.status,
			}).toEqual({ readerText: 'before', accessLost: true, newRequestStatus: 403 })
		} finally {
			await reader.stop()
			await writer.stop()
		}
	})
})
