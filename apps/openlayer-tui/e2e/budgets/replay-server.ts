/**
 * A local stand-in for the API, Electric, and the durable stream, so the budget checks need no
 * devstack. It answers only what openlayer-tui asks on Home, a task's session list, and a
 * followed session, the way the real servers were measured to answer on a devstack:
 *
 * - `/.well-known/openlayer` names this server as every origin, with the contract hash the
 *   binary was built from, so the binary reaches it through `--server` as it reaches a real one.
 * - A shape at `offset=-1` is one gzipped response with every row and `snapshot-end`; the next
 *   request is `up-to-date` at `0_inf`; a `live=true` request is held, then `up-to-date` again.
 * - A session's durable stream writes one `text_delta` every `liveIntervalMs`, in blocks of
 *   `DELTAS_PER_BLOCK`. A reader at `-1` gets the current block from its start, so its
 *   `delta_seq` begins at 0, as a daemon's stream does for a new reader.
 * - A task's artifacts and artifact comments are shapes. Every artifact body is in object
 *   storage: `uploads.downloadUrl` names `/storage/<artifact id>` here, which serves its bytes
 *   to a GET with no credential, as a presigned S3 URL does.
 */
import { gzipSync } from 'bun'

import { CONTRACT_HASH } from '../../../../contracts/openlayer-api-contract/src/contract-hash.generated'
import { type Fixture, type Row, SCHEMAS, type Schema } from './fixture'

/** The launch defaults are read from it at sign-in. */
const USER_SETTINGS = {
	effective: {
		experimentalSubagentsEnabled: false,
		claudeCodeEffectRuntimeEnabled: false,
		haikuResearchSubagentsEnabled: false,
		linearEnabled: false,
	},
	userSettings: {
		theme: 'system',
		experimentalSubagentsEnabled: false,
		claudeCodeEffectRuntimeEnabled: false,
		haikuResearchSubagentsEnabled: false,
		defaultModel: 'opus',
		defaultAgent: 'claude',
		preferBatchQueueDelivery: true,
		sidebarVariant: 'flat',
		showTaskPhaseLabels: false,
		projectsV2Enabled: false,
		experiments: {},
		onboardingDismissedAt: null,
		firstTaskCompletedAt: null,
		firstStructuredWorkflowCompletedAt: null,
		firstInboundCommentReceivedAt: null,
	},
	orgSettings: {
		experimentalSubagentsEnabled: false,
		linearIntegrationEnabled: false,
		multiplayerPromptingEnabled: false,
		haikuResearchSubagentsEnabled: false,
		enableCreatingPubliclyShareableLinks: false,
		commitTrackingEnabled: false,
	},
	linearNeedsReauth: false,
}

const DELTAS_PER_BLOCK = 100
/** Electric holds an idle live request about 20 s; the client allows 60 s. */
const LONG_POLL_HOLD_MS = 20_000
const DELTA_TEXT = 'streamed word '

export type ReplayServer = {
	origin: string
	bodyBytesServed: () => number
	/** Requests it had no answer for: a run that made one measured an error, not the work. */
	misses: () => string[]
	deltasWritten: (sessionId: string) => number
	stop: () => Promise<void>
}

type Shape = { schema: Schema; table: string; rows: Row[] }

type StreamValue = { type: string; key: string; value: Record<string, unknown>; headers: { operation: 'insert' } }

class LiveStream {
	readonly log: StreamValue[] = []
	private blockStart = 0
	private block = 0
	private waiters: (() => void)[] = []

	constructor(private readonly sessionId: string) {
		this.startBlock()
	}

	write() {
		const seq = this.log.length - this.blockStart - 1
		if (seq >= DELTAS_PER_BLOCK) {
			this.append('text_block_stop', `${this.blockKey()}:stop`, {})
			this.block++
			this.startBlock()
		} else {
			this.append('text_delta', `${this.blockKey()}:${seq}`, { delta_seq: seq, content: DELTA_TEXT })
		}
		for (const wake of this.waiters.splice(0)) wake()
	}

	/** The values after `offset`, waiting up to `holdMs` for one. `-1` starts at the current block. */
	async read(offset: string, holdMs: number): Promise<{ values: StreamValue[]; next: number }> {
		const from = offset === '-1' ? this.blockStart : Number(offset)
		if (from >= this.log.length) {
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, holdMs)
				this.waiters.push(() => {
					clearTimeout(timer)
					resolve()
				})
			})
		}
		return { values: this.log.slice(from), next: this.log.length }
	}

	private blockKey() {
		return `${this.sessionId}:block-${this.block}`
	}

	private startBlock() {
		this.blockStart = this.log.length
		this.append('text_block_start', `${this.blockKey()}:start`, {})
	}

	private append(type: string, key: string, extra: Record<string, unknown>) {
		this.log.push({
			type,
			key,
			value: {
				// A live block's id never matches a saved row, so no handoff removes it mid-run.
				conversation_event_id: `${this.sessionId.slice(0, 24)}${String(this.block).padStart(12, '0')}`,
				message_seq: 1_000_000 + this.block,
				timestamp: 0,
				block_seq: 0,
				...extra,
			},
			headers: { operation: 'insert' },
		})
	}
}

function shapeMessages(shape: Shape) {
	return [
		...shape.rows.map((row) => ({
			key: `"public"."${shape.table}"/"${row.id}"`,
			value: row,
			headers: { operation: 'insert', relation: ['public', shape.table] },
		})),
		{ headers: { control: 'snapshot-end', xmin: '1', xmax: '1', xip_list: [] } },
	]
}

function json(body: unknown, init: ResponseInit = {}, gzip = false): Response {
	const bytes = new TextEncoder().encode(JSON.stringify(body))
	const headers = new Headers(init.headers)
	headers.set('content-type', 'application/json')
	if (!gzip) return new Response(bytes, { ...init, headers })
	headers.set('content-encoding', 'gzip')
	return new Response(gzipSync(bytes), { ...init, headers })
}

export function startReplayServer(fixture: Fixture, liveIntervalMs: number): ReplayServer {
	const shapes = new Map<string, Shape>()
	const add = (path: string, table: keyof typeof SCHEMAS, rows: Row[]) =>
		shapes.set(path, { schema: SCHEMAS[table], table, rows })
	add('/v2/tasks', 'tasks', fixture.tasks)
	add('/v2/sessions', 'sessions', fixture.sessions)
	// The fixture's sessions have no host, so the session screen's hosts shape is empty.
	add('/v3/session-hosts', 'online_hosts', [])
	// No host reported its commands, so the composer offers the fallback list.
	add('/v3/agent-slash-commands', 'agent_slash_commands', [])
	for (const task of fixture.tasks) {
		add(
			`/v2/tasks/${task.id}/sessions`,
			'sessions',
			fixture.sessions.filter((session) => session.task_id === task.id),
		)
		add(
			`/v2/tasks/${task.id}/artifacts`,
			'artifacts',
			fixture.review.artifacts.filter((artifact) => artifact.task_id === task.id),
		)
		add(
			`/v2/tasks/${task.id}/artifact-comments`,
			'artifact_comments',
			fixture.review.comments.filter((comment) => comment.task_id === task.id),
		)
	}
	for (const session of fixture.sessions) {
		const id = session.id ?? ''
		add(`/v2/sessions/${id}/events`, 'conversation_events', fixture.events.get(id) ?? [])
		add(`/v2/sessions/${id}/queued-messages`, 'queued_messages', [])
		add(`/v2/sessions/${id}/approvals`, 'approvals', [])
	}
	// Encoded and compressed once, before the first request, so no sample pays for it; devstack's
	// Electric spent about 65 ms on the large snapshot (ADR 0010), which is server time, not the TUI's.
	const snapshots = new Map(
		[...shapes].map(([path, shape]) => {
			const plain = new TextEncoder().encode(JSON.stringify(shapeMessages(shape)))
			return [path, { plain, gzipped: gzipSync(plain) }]
		}),
	)
	const streams = new Map<string, LiveStream>()
	const ticker = setInterval(() => {
		for (const stream of streams.values()) stream.write()
	}, liveIntervalMs)

	const misses: string[] = []
	const miss = (request: string) => {
		misses.push(request)
		return new Response(`replay server: no route for ${request}`, { status: 404 })
	}

	const shapeResponse = async (path: string, url: URL, gzip: boolean): Promise<Response> => {
		const shape = shapes.get(path)
		const snapshot = snapshots.get(path)
		if (!shape || !snapshot) return miss(`GET ${path}`)
		const handle = `replay-${path.replaceAll('/', '-')}`
		const headers = {
			'electric-handle': handle,
			'electric-schema': JSON.stringify(shape.schema),
			'cache-control': 'no-store',
		}
		const offset = url.searchParams.get('offset')
		if (offset === '-1') {
			const response = new Response(gzip ? snapshot.gzipped : snapshot.plain, {
				headers: { ...headers, 'electric-offset': '0_0', 'content-type': 'application/json' },
			})
			if (gzip) response.headers.set('content-encoding', 'gzip')
			return response
		}
		if (url.searchParams.get('live') === 'true') await Bun.sleep(LONG_POLL_HOLD_MS)
		return json(
			[{ headers: { control: 'up-to-date' } }],
			{ headers: { ...headers, 'electric-offset': '0_inf', 'electric-cursor': String(Date.now()) } },
			gzip,
		)
	}

	const streamResponse = async (sessionId: string, request: Request, url: URL): Promise<Response> => {
		let stream = streams.get(sessionId)
		if (!stream) {
			stream = new LiveStream(sessionId)
			streams.set(sessionId, stream)
		}
		if (request.method === 'HEAD') return new Response(null, { status: 200 })
		const { values, next } = await stream.read(url.searchParams.get('offset') ?? '-1', LONG_POLL_HOLD_MS)
		const headers = { 'stream-next-offset': String(next), 'stream-cursor': String(next) }
		if (values.length === 0) return new Response(null, { status: 204, headers })
		return json(values, { headers }, (request.headers.get('accept-encoding') ?? '').includes('gzip'))
	}

	let bodyBytesServed = 0
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		// A held long-poll must outlive Bun's 10 s default idle timeout.
		idleTimeout: 0,
		async fetch(request) {
			const url = new URL(request.url)
			const path = url.pathname
			const gzip = (request.headers.get('accept-encoding') ?? '').includes('gzip')
			if (path === '/.well-known/openlayer') {
				const origin = url.origin
				return json({ apiOrigin: origin, syncOrigin: origin, appOrigin: origin, contractHash: CONTRACT_HASH })
			}
			if (path === '/rpc/api/v1/auth/session/me') {
				return json({
					administers: false,
					role: 'member',
					user: {
						id: fixture.userId,
						displayName: 'Budget user',
						email: 'budget@openlayer.localhost',
						firstName: null,
						lastName: null,
						profilePictureUrl: null,
					},
				})
			}
			if (path === '/rpc/api/v1/organization/members/list') return json({ members: [] })
			if (path === '/rpc/api/v1/hosts/alias/list') return json({ aliases: [] })
			if (path === '/rpc/api/v1/auth/user/settings/get') return json(USER_SETTINGS)
			if (path === '/rpc/api/v1/durableStreams/sessions/getOrHydrate') {
				const body = (await request.json()) as { sessionIds: string[] }
				return json({ streams: body.sessionIds.map((sessionId) => ({ sessionId, status: 'exists' })) })
			}
			if (path === '/rpc/api/v1/uploads/downloadUrl') {
				const { artifactId } = (await request.json()) as { artifactId: string }
				return json({ downloadUrl: `${url.origin}/storage/${artifactId}` })
			}
			const stored = /^\/storage\/([^/]+)$/u.exec(path)
			if (stored?.[1] && request.method === 'GET') {
				const body = fixture.review.bodies.get(stored[1])
				if (!body) return new Response('no such object', { status: 404 })
				bodyBytesServed += body.length
				return new Response(body, { headers: { 'content-type': 'application/octet-stream' } })
			}
			const stream = /^\/streams\/sessions\/([^/]+)$/u.exec(path)
			if (stream?.[1]) return streamResponse(stream[1], request, url)
			if (request.method === 'GET') return shapeResponse(path, url, gzip)
			return miss(`${request.method} ${path}`)
		},
	})

	return {
		origin: `http://127.0.0.1:${server.port}`,
		bodyBytesServed: () => bodyBytesServed,
		misses: () => [...new Set(misses)],
		deltasWritten: (sessionId) => streams.get(sessionId)?.log.length ?? 0,
		stop: async () => {
			clearInterval(ticker)
			await server.stop(true)
		},
	}
}
