/**
 * The rows the replay server serves, as Electric sends them: every column Postgres text or null,
 * typed by an `electric-schema` header. Seeded, so every run and both CI runners see the same
 * bytes.
 *
 * The session-readable session is the production p90 of ADR 0005 (1,500 events, about 4 MB),
 * with the size spread of the devstack spike's seed (`q2-seed-events.ts`): 40 B user messages to
 * 40 KB tool results. The one-turn session holds the same bytes with every user message but the
 * first spoken by the assistant, so all 1,500 events are one turn: ADR 0009's worst case for the
 * per-turn fold. The budget task also holds the slice B review corpus (`review-corpus.ts`), so the
 * memory check reviews it beside the p90 session.
 */
import { type ReviewCorpus, REVIEW_SCHEMAS, buildReviewCorpus } from './review-corpus'

export type Row = Record<string, string | null>

/** Column name to Postgres type, the `electric-schema` header of one table. */
export type Schema = Record<string, { type: string }>

export type Fixture = {
	userId: string
	tasks: Row[]
	sessions: Row[]
	events: Map<string, Row[]>
	/** The task whose session list the budgets open. Its sessions: `large` first, then `oneTurn`. */
	budgetTask: string
	large: string
	oneTurn: string
	review: ReviewCorpus
}

export const EVENTS_PER_SESSION = 1_500

const schema = (columns: Record<string, string>): Schema =>
	Object.fromEntries(Object.entries(columns).map(([name, type]) => [name, { type }]))

export const SCHEMAS = {
	tasks: schema({
		id: 'uuid',
		name: 'text',
		slug: 'text',
		archived: 'bool',
		is_draft: 'bool',
		resource_owner_user_id: 'text',
		created_at: 'int8',
		updated_at: 'int8',
	}),
	sessions: schema({
		id: 'uuid',
		task_id: 'uuid',
		coding_agent: 'text',
		title: 'text',
		status: 'text',
		permissions_mode: 'text',
		created_at: 'int8',
		last_activity_at: 'int8',
		archived: 'bool',
		created_by: 'text',
		resource_owner_user_id: 'text',
		working_directory: 'text',
	}),
	conversation_events: schema({
		id: 'uuid',
		session_id: 'uuid',
		event_type: 'text',
		role: 'text',
		content: 'text',
		tool_call_id: 'text',
		tool_name: 'text',
		tool_input_json: 'jsonb',
		tool_result_for_id: 'text',
		tool_result_content: 'text',
		created_at: 'int8',
	}),
	queued_messages: schema({ id: 'uuid', session_id: 'uuid' }),
	approvals: schema({ id: 'uuid', session_id: 'uuid' }),
	online_hosts: schema({ host_id: 'uuid', user_id: 'text' }),
	agent_slash_commands: schema({
		user_id: 'text',
		host_id: 'text',
		agent: 'text',
		workspace_path: 'text',
		commands: 'jsonb',
		skills: 'jsonb',
	}),
	...REVIEW_SCHEMAS,
} as const

export type Rng = ReturnType<typeof random>

/** mulberry32: small, seedable, and the same on every platform. */
function random(seed: number) {
	let state = seed >>> 0
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
	}
	const between = (lo: number, hi: number) => Math.floor(lo + next() * (hi - lo))
	const hex = (digits: number) => Array.from({ length: digits }, () => between(0, 16).toString(16)).join('')
	return {
		next,
		between,
		/** A version-7-shaped UUID, so `TaskId::parse` and `SessionId::parse` accept it. */
		uuid: () => `${hex(8)}-${hex(4)}-7${hex(3)}-8${hex(3)}-${hex(12)}`,
	}
}

const WORDS = 'the agent reads file function returns value test passes build error fix import module type schema'.split(
	' ',
)

function sessionEvents(rng: ReturnType<typeof random>, sessionId: string, startMs: number): Row[] {
	const text = (bytes: number) => {
		let s = ''
		while (s.length < bytes) s += `${WORDS[rng.between(0, WORDS.length)]}${rng.next() < 0.1 ? '\n' : ' '}`
		return s.slice(0, bytes)
	}
	const rows: Row[] = []
	const base = {
		session_id: sessionId,
		content: null,
		tool_call_id: null,
		tool_name: null,
		tool_input_json: null,
		tool_result_for_id: null,
		tool_result_content: null,
	}
	const push = (row: Partial<Row>) =>
		rows.push({ ...base, ...row, id: rng.uuid(), created_at: String(startMs + rows.length * 1_000) })
	const message = (role: 'user' | 'assistant', bytes: number) =>
		push({ event_type: 'message', role, content: text(bytes) })
	const toolPair = () => {
		const callId = `toolu_${rng.uuid()}`
		push({
			event_type: 'tool_call',
			role: 'assistant',
			tool_call_id: callId,
			tool_name: 'Read',
			tool_input_json: JSON.stringify({
				file_path: `/repo/src/${text(30).replace(/\W/g, '')}.ts`,
				note: text(rng.between(200, 2_000)),
			}),
		})
		push({
			event_type: 'tool_result',
			role: 'user',
			tool_result_for_id: callId,
			tool_result_content: text(rng.next() < 0.1 ? rng.between(10_000, 40_000) : rng.between(500, 5_000)),
		})
	}
	while (rows.length < EVENTS_PER_SESSION) {
		message('user', rng.between(40, 600))
		message('assistant', rng.between(500, 6_000))
		for (let k = rng.between(2, 7); k > 0; k--) toolPair()
		message('assistant', rng.between(500, 5_000))
	}
	// A cut that splits a call from its result would leave a dangling call, which the web shows too.
	rows.length = EVENTS_PER_SESSION
	return rows
}

/** Payload bytes as the spike counted them: text, tool results, and tool inputs. */
export function payloadBytes(rows: Row[]): number {
	const length = (value: string | null | undefined) => Buffer.byteLength(value ?? '')
	return rows.reduce(
		(sum, row) => sum + length(row.content) + length(row.tool_result_content) + length(row.tool_input_json),
		0,
	)
}

/**
 * Home holds `taskCount` tasks with one to three short sessions each, so its shapes carry a
 * realistic list; the budget task is the newest, at the top.
 */
export function buildFixture(seed = 20_261_216, taskCount = 40): Fixture {
	const rng = random(seed)
	const userId = rng.uuid()
	const now = 1_765_000_000_000
	const tasks: Row[] = []
	const sessions: Row[] = []
	const events = new Map<string, Row[]>()
	const task = (name: string, at: number) => {
		const id = rng.uuid()
		tasks.push({
			id,
			name,
			slug: `${name.toLowerCase().replace(/\W+/g, '-')}-${id.slice(0, 6)}`,
			archived: 'f',
			is_draft: 'f',
			resource_owner_user_id: userId,
			created_at: String(at),
			updated_at: String(at),
		})
		return { id, slug: tasks.at(-1)?.slug ?? '' }
	}
	const session = (taskId: string, title: string, at: number) => {
		const id = rng.uuid()
		sessions.push({
			id,
			task_id: taskId,
			coding_agent: 'claude-code',
			title,
			status: 'running',
			permissions_mode: 'default',
			created_at: String(at),
			last_activity_at: String(at),
			archived: 'f',
			created_by: userId,
			resource_owner_user_id: userId,
			working_directory: '/repo',
		})
		return id
	}
	for (let n = 0; n < taskCount - 1; n++) {
		const at = now - (n + 1) * 3_600_000
		const { id } = task(`Budget filler task ${n}`, at)
		for (let s = rng.between(1, 4); s > 0; s--) {
			const sessionId = session(id, `Filler session ${n}.${s}`, at + s)
			events.set(sessionId, sessionEvents(rng, sessionId, at).slice(0, 20))
		}
	}
	const budget = task('Budget session task', now)
	const budgetTask = budget.id
	// The large session is the most recently active, so the session list opens on it.
	const large = session(budgetTask, 'Large session', now)
	const oneTurn = session(budgetTask, 'One-turn session', now - 1)
	const largeEvents = sessionEvents(rng, large, now - 3_600_000)
	events.set(large, largeEvents)
	events.set(
		oneTurn,
		largeEvents.map((row, index) => ({
			...row,
			id: rng.uuid(),
			session_id: oneTurn,
			role: index > 0 && row.event_type === 'message' ? 'assistant' : (row.role ?? null),
		})),
	)
	// Built last, so the slice A rows stay what they were.
	const review = buildReviewCorpus(rng, budget, userId, now)
	return { userId, tasks, sessions, events, budgetTask, large, oneTurn, review }
}
