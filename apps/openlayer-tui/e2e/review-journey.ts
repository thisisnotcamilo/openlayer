#!/usr/bin/env bun
/**
 * Slice B's journey against a devstack, through the real TUI and then the web, ending in the
 * same database state from both (ADR 0002).
 *
 * On a session screen the TUI opens plan.md, comments on one block and on a range of two, sees
 * each comment pending and then confirmed, and sends both with `S` (send and resolve) while the
 * agent is idle. Then it asks the agent for a long command, comments once more, and sends with
 * `S` while the agent runs, so the comments are queued. The web does the same on a second,
 * identical task. The script asserts each step on the screen and in the database, then
 * compares the two sides' comments, the messages that carried them, and the queued rows column
 * by column, with ids and times masked. It exits 1 on any difference.
 *
 * Needs what session-journey.ts needs: the stack running, the shared test user in the root
 * `.env`, and that user's daemon online. Each run starts two short Haiku sessions.
 *
 *   bun apps/openlayer-tui/e2e/review-journey.ts [--stack-root DIR] [--keep] [--reuse TUI_TASK,WEB_TASK]
 *
 * `--keep` leaves the TUI run up as `tmux-review-journey` after a failure. `--reuse` runs the
 * steps on two existing tasks, each with plan.md and one session, instead of seeding new ones,
 * so the script can be debugged without starting sessions; it resolves their open comments and
 * turns bypass permissions on first, and compares only the rows this run wrote.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { check, literal, openDevstack, repoRoot, stackRootOf, step } from './devstack-journey'
import {
	type Terminal,
	WaitTimeout,
	attachTerminal,
	devstackRun,
	forwardedEnvironment,
	launchTerminal,
	listTerminals,
	run,
	waitForScreen,
	waitUntil,
} from './terminal-driver'

const args = Bun.argv.slice(2)
const keep = args.includes('--keep')
const stackRoot = stackRootOf(args)
const reuseFlag = args.indexOf('--reuse')
const reuse = reuseFlag === -1 ? undefined : args[reuseFlag + 1]?.split(',')
if (reuse && reuse.length !== 2) throw new Error('--reuse needs TUI_TASK,WEB_TASK')

const OUT = '/tmp/tui-review-journey'
const PLAN = `# Cache warmup plan

The cache starts cold after each deploy, so the first requests are slow.

- Warm the top routes after deploy
- Stop warming once traffic arrives

Measure the first minute of latency.
`
const PROMPT =
	'Reply with the single word ready. When you later receive review comments, acknowledge them in one short sentence and use no tools.'
// The command sleeps, so the agent is still running when the last comments go out.
const BUSY_TEXT = 'Run exactly this one Bash command and nothing else: sleep 30. Then reply with the single word done.'
const BLOCK_COMMENT = 'Say why the cache starts cold.'
const RANGE_COMMENT = 'Merge these two steps.'
const QUEUED_COMMENT = 'Name the latency target.'
const AGENT_MS = 180_000

const { status, query, sessionStatus, untilStatus, browser, refOf, clickRef, cli, cliSignIn, onlineHost, tuiSignIn } =
	await openDevstack(stackRoot)

/** One side of the comparison: its task, the session the comments go to, and plan.md. */
interface Side {
	task: string
	session: string
	artifact: string
}

// The database, limited to what this run wrote

const since = (await query<{ now: number }>(`select (extract(epoch from now()) * 1000)::bigint as now`))[0]?.now
if (since === undefined) throw new Error('the database did not say what time it is')
const exportsSql = (session: string) =>
	`select * from conversation_events where session_id = ${literal(session)} and role = 'user' and event_type = 'message' and content like '<comments for=%' and created_at >= ${since} order by created_at`
const commentsSql = (task: string) =>
	`select * from artifact_comments where task_id = ${literal(task)} and created_at >= ${since} order by created_at`
const queuedSql = (session: string) =>
	`select * from queued_messages where session_id = ${literal(session)} and created_at >= ${since} order by created_at`

function untilIdle(side: Side, what: string) {
	return untilStatus(side.session, 'ready_for_input', what, AGENT_MS)
}

function untilRunning(side: Side) {
	return untilStatus(side.session, 'running', 'the agent to run the long command', 30_000)
}

async function untilComment(side: Side, text: string) {
	const rows = await waitUntil(
		async () => {
			const found = await query<{ is_resolved: boolean }>(
				`select is_resolved from artifact_comments where task_id = ${literal(side.task)} and content_text = ${literal(text)} and created_at >= ${since}`,
			)
			return found.length > 0 ? found : undefined
		},
		`the comment "${text}" in the database`,
		15_000,
	)
	check(rows.length === 1 && !rows[0]?.is_resolved, `one open artifact_comments row says "${text}"`)
}

async function untilExports(side: Side, count: number) {
	const rows = await waitUntil(
		async () => {
			const found = await query<{ content: string }>(exportsSql(side.session))
			return found.length >= count ? found : undefined
		},
		`${count} exported message(s)`,
		AGENT_MS,
	)
	check(rows.length === count, `${count} conversation event(s) carry the exported comments`)
}

async function untilAllResolved(side: Side, count: number) {
	await waitUntil(
		async () => {
			const rows = await query<{ is_resolved: boolean }>(commentsSql(side.task))
			return rows.length === count && rows.every((row) => row.is_resolved) ? true : undefined
		},
		`all ${count} comments to be resolved`,
		30_000,
	)
	console.log(`  ok: all ${count} comments are resolved`)
}

async function queuedExport(side: Side) {
	const rows = await waitUntil(
		async () => {
			const found = await query<{ id: string; status: string; content: string }>(queuedSql(side.session))
			return found.length > 0 ? found : undefined
		},
		'the queued export',
		15_000,
	)
	check(
		rows.length === 1 && rows[0]?.status === 'pending' && rows[0].content.includes(QUEUED_COMMENT),
		'one pending queued_messages row carries the last comment',
	)
	return rows[0].id
}

async function untilDelivered(side: Side, queued: string) {
	await waitUntil(
		async () =>
			(
				await query<{ status: string }>(
					`select q.status from queued_messages q join conversation_events e on e.id = q.id where q.id = ${literal(queued)}`,
				)
			)[0]?.status === 'delivered' || undefined,
		'the queued export to be delivered as its own event',
		AGENT_MS,
	)
	console.log('  ok: the queued row is delivered, and its event shares its id')
}

// Seeding, or reusing two tasks while the script is debugged

async function seed(runId: string): Promise<Side> {
	const created = (await cli(
		'api',
		'tasks',
		'create',
		'--name',
		`Review journey ${runId}`,
		'--default-working-directory',
		'/tmp',
		'--worktree-timing',
		'never',
	)) as { task: { id: string } }
	const task = created.task.id
	await cli('api', 'uploads', 'upsert-text', '--task-id', task, '--file-name', 'plan.md', '--content', PLAN)
	const workDirectory = `/tmp/openlayer-tui-review-journey/${runId}`
	await run(['mkdir', '-p', workDirectory])
	const launched = (await cli(
		'api',
		'sessions',
		'launch',
		'--task-id',
		JSON.stringify(task),
		'--title',
		JSON.stringify('Review session'),
		'--text',
		PROMPT,
		'--working-directory',
		workDirectory,
		'--host-id',
		await onlineHost(),
		'--coding-agent',
		'claude',
		'--provider',
		'anthropic',
		'--model',
		'haiku',
		'--permissions-mode',
		'bypass',
	)) as { session: { id: string } }
	return { task, session: launched.session.id, artifact: await planOf(task) }
}

async function planOf(task: string): Promise<string> {
	const plan = await query<{ id: string }>(
		`select id from artifacts where task_id = ${literal(task)} and file_name = 'plan.md' and not is_deleted`,
	)
	if (!plan[0]) throw new Error(`task ${task} has no plan.md`)
	return plan[0].id
}

async function reused(task: string): Promise<Side> {
	const sessions = await query<{ id: string }>(`select id from sessions where task_id = ${literal(task)}`)
	if (sessions.length !== 1 || !sessions[0]) throw new Error(`task ${task} needs exactly one session`)
	const side = { task, session: sessions[0].id, artifact: await planOf(task) }
	await cli('api', 'comments', 'resolve-all', '--artifact-id', side.artifact)
	await cli('api', 'sessions', 'update', '--session-id', side.session, '--permissions-mode', 'bypass')
	return side
}

// The TUI

/** The comments column's rows, cut from the document that shares their screen lines. */
function threadRows(lines: string[]): string[] {
	const header = lines.findIndex((line) => line.includes('Comments · Open ·'))
	const column = lines[header]?.indexOf('Comments · Open ·') ?? 0
	return header === -1 ? [] : lines.slice(header + 1).map((line) => line.slice(column))
}

/** The state beside the author of the thread that says `text`, 'confirmed' when it shows none. */
function threadState(rows: string[], text: string): string | undefined {
	// A thread is its author's row, then its text wrapped below, until the next thread or section.
	for (const [index, row] of rows.entries()) {
		if (!row.startsWith('● ')) continue
		const next = rows.findIndex((other, at) => at > index && (!other.startsWith(' ') || !other.trim()))
		const body = rows.slice(index + 1, next === -1 ? undefined : next)
		if (body.map((line) => line.trim()).join(' ') === text)
			return /(Sending…|Saving…)$/u.exec(row)?.[1] ?? 'confirmed'
	}
	return undefined
}

/**
 * Posts the comment in the editor and follows its thread in the comments column, polling as fast as
 * tmux answers: on a local stack the row is pending for only tens of milliseconds. While the
 * agent runs, the server can confirm a comment before the TUI draws a frame, so the pending row
 * is required only when `seePending` is set.
 */
async function postAndConfirm(tui: Terminal, side: Side, text: string, seePending: boolean) {
	const states: string[] = []
	await tui.send('Enter')
	const deadline = Date.now() + 15_000
	while (states.at(-1) !== 'confirmed' && Date.now() < deadline) {
		const state = threadState(threadRows(await tui.capture()), text)
		if (state && states.at(-1) !== state) states.push(state)
	}
	check(
		states.at(-1) === 'confirmed' && states.length >= (seePending ? 2 : 1),
		`"${text}" showed ${states.join(', then ')}`,
	)
	await untilComment(side, text)
}

async function tuiJourney(side: Side) {
	if ((await listTerminals()).includes('tmux-review-journey')) await attachTerminal('tmux-review-journey').stop()
	const binary = join(Bun.env.CARGO_TARGET_DIR ?? join(repoRoot, 'target'), 'release', 'openlayer-tui')
	await run(['cargo', 'build', '--release', '-p', 'openlayer-tui'], { cwd: repoRoot })
	const devstack = await devstackRun(stackRoot)
	const tui = await launchTerminal('tmux', {
		id: 'review-journey',
		cwd: '/tmp',
		command: [binary, ...devstack.args, side.task],
		environment: { ...forwardedEnvironment(Bun.env), ...devstack.environment },
		size: { columns: 160, rows: 48 },
	})
	try {
		await tuiSignIn(tui)
		await tuiSteps(tui, side)
		await tui.stop()
	} catch (error) {
		if (!keep) await tui.stop()
		throw error
	}
}

async function tuiSteps(tui: Terminal, side: Side) {
	step('TUI: the task opens on its session list, and the session on Enter')
	await waitForScreen(tui, 'Review session', 'the session list', 20_000)
	await tui.send('Enter')
	await untilIdle(side, 'the session to be idle')
	await waitForScreen(tui, /· Idle · .*1 artifact/u, 'the idle session header', 15_000)

	step('TUI: a opens the artifact list, Enter opens plan.md, t shows its comments')
	await tui.send('a')
	await waitForScreen(tui, 'Enter opens', 'the artifact list', 10_000)
	await tui.send('Enter')
	await waitForScreen(tui, 'plan.md · No open comments', 'plan.md with no open comments', 15_000)
	await tui.send('t')
	await waitForScreen(tui, 'Comments · Open · 0', 'the comments column', 5_000)

	step('TUI: c comments on the paragraph under the title')
	await tui.send('j')
	await tui.send('c')
	await waitForScreen(tui, 'Comment on this block', 'the comment editor', 5_000)
	await tui.type(BLOCK_COMMENT)
	await postAndConfirm(tui, side, BLOCK_COMMENT, true)

	step('TUI: v selects the two list items, and c comments on their range')
	await tui.send('j')
	await tui.send('v')
	await tui.send('j')
	await tui.send('c')
	await tui.type(RANGE_COMMENT)
	await postAndConfirm(tui, side, RANGE_COMMENT, true)
	await waitForScreen(tui, 'plan.md · 2 open comments', 'two open comments', 5_000)

	step('TUI: S sends both comments to the idle agent and resolves them')
	await tui.send('S')
	await waitForScreen(tui, 'Comments sent to the agent.', 'the sent notice', 15_000)
	await untilExports(side, 1)
	await untilAllResolved(side, 2)
	await waitForScreen(tui, 'plan.md · No open comments', 'no open comments', 15_000)
	await untilIdle(side, 'the agent to acknowledge the comments')

	step('TUI: Tab and i ask the agent for a long command')
	await tui.send('Tab')
	await tui.send('i')
	await tui.type(BUSY_TEXT)
	await tui.send('Enter')
	await untilRunning(side)

	step('TUI: while the agent runs, comment on the last block and send with S')
	await tui.send('Tab')
	await tui.send('G')
	await tui.send('c')
	await tui.type(QUEUED_COMMENT)
	await postAndConfirm(tui, side, QUEUED_COMMENT, false)
	check((await sessionStatus(side.session)) === 'running', 'the agent is still running')
	await tui.send('S')
	await waitForScreen(tui, 'The agent is working, so your comments are queued.', 'the queued notice', 15_000)
	const queued = await queuedExport(side)
	await untilAllResolved(side, 3)
	await untilDelivered(side, queued)
	await untilExports(side, 2)
	await untilIdle(side, 'the agent to finish')
	const final = await waitForScreen(tui, 'plan.md · No open comments', 'the final screen', 15_000)
	await Bun.write(join(OUT, 'tui-final-screen.txt'), `${final.join('\n')}\n`)

	step('TUI: quit with :q')
	await tui.send(':')
	await tui.type('q')
	await tui.send('Enter')
	const exit = await waitUntil(() => tui.exitStatus(), 'the TUI to exit', 10_000)
	check(exit === 0, 'the TUI exited with status 0')
}

// The web, on the second task

/** The ref of the `index`th block of `role` in the open artifact, counted from the end when negative. */
function blockRef(role: 'paragraph' | 'listitem', index: number): Promise<string> {
	return waitUntil(
		async () => {
			const lines = (await browser('snapshot', '-i')).split('\n')
			const region = lines.findIndex((line) => line.includes('region "Artifact document"'))
			if (region === -1) return undefined
			const depth = (line: string) => line.search(/\S/u)
			const inside: string[] = []
			for (const line of lines.slice(region + 1)) {
				if (depth(line) <= depth(lines[region] ?? '')) break
				inside.push(line)
			}
			const blocks = inside.filter((line) => line.trimStart().startsWith(`- ${role} "`))
			const ref = blocks.at(index)?.match(/\bref=(e\d+)/u)?.[1]
			return ref && `@${ref}`
		},
		`${role} ${index} in the open artifact`,
		15_000,
	)
}

async function webComment(side: Side, text: string) {
	await clickRef(/textbox "Add comment\.\.\." \[/u, 'the comment composer')
	await browser('keyboard', 'type', text)
	await browser('press', 'Meta+Enter')
	await untilComment(side, text)
}

async function webJourney(side: Side) {
	await browser('set', 'viewport', '1800', '1100')
	await browser('open', `${status.routes.ui}/sessions/${side.session}`)
	await Bun.sleep(3_000)
	// The hotkeys guide opens over the page on a profile's first visit.
	if (await refOf(/heading "Hotkeys guide"/u)) await browser('press', 'Escape')
	await untilIdle(side, 'the session to be idle')

	step('web: open plan.md from the artifacts pane')
	// The pane reopens the artifact the profile last had open; the journey starts from the list.
	const back = await refOf(/button "Back to artifact list" \[/u)
	if (back) await browser('click', `@${back}`)
	await clickRef(/button "plan\.md \d+" \[/u, 'plan.md in the artifacts pane')
	await waitUntil(() => refOf(/region "Artifact document"/u), 'the artifact document', 15_000)

	step('web: comment on the paragraph under the title')
	await browser('click', await blockRef('paragraph', 0))
	await webComment(side, BLOCK_COMMENT)

	step('web: Shift+J selects the two list items, and c comments on their range')
	await browser('click', await blockRef('listitem', 0))
	await clickRef(/button "Discard" \[/u, 'the discard button')
	await browser('press', 'Shift+J')
	await browser('press', 'c')
	await webComment(side, RANGE_COMMENT)

	step('web: Send & resolve sends both comments to the idle agent')
	await clickRef(/button "Send & resolve: 2 open comments" \[/u, 'the send and resolve button')
	await untilExports(side, 1)
	await untilAllResolved(side, 2)
	await untilIdle(side, 'the agent to acknowledge the comments')

	step('web: ask the agent for a long command')
	await clickRef(/editable \[tabindex, contenteditable\]/u, 'the composer')
	await browser('keyboard', 'type', BUSY_TEXT)
	await clickRef(/button "Send" \[/u, 'the send button')
	await untilRunning(side)

	step('web: while the agent runs, comment on the last block and Send & resolve')
	await browser('click', await blockRef('paragraph', -1))
	await webComment(side, QUEUED_COMMENT)
	check((await sessionStatus(side.session)) === 'running', 'the agent is still running')
	await clickRef(/button "Send & resolve: 1 open comment" \[/u, 'the send and resolve button')
	const queued = await queuedExport(side)
	await untilAllResolved(side, 3)
	await untilDelivered(side, queued)
	await untilExports(side, 2)
	await untilIdle(side, 'the agent to finish')
	await browser('screenshot', join(OUT, 'web-final.png'))
}

// The comparison (ADR 0002)

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u
/** Written by the agent or its runtime, so they differ between any two runs of one prompt. */
const AGENT_AUTHORED = new Set(['coding_agent_event_id', 'coding_agent_session_id', 'input_tokens', 'output_tokens'])

/**
 * A row with ids and times masked; null stays null, so a column set on one side only still
 * differs. An export names each comment by its id's last 12 digits, so that becomes the
 * comment's place in the run.
 */
function masked(row: Record<string, unknown>, places: Map<string, string>): Record<string, unknown> {
	const mask = (key: string, value: unknown) => {
		if (value === null) return null
		if (key.endsWith('_at')) return '<time>'
		if (AGENT_AUTHORED.has(key)) return '<agent>'
		if (typeof value !== 'string') return value
		if (UUID.test(value)) return '<id>'
		return value.replace(
			/<comment id="([\da-f]{12})">/gu,
			(_, suffix: string) => `<comment id="${places.get(suffix) ?? 'unknown'}">`,
		)
	}
	return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, mask(key, value)]))
}

async function placesOf(side: Side): Promise<Map<string, string>> {
	const comments = await query<{ id: string }>(commentsSql(side.task))
	return new Map(comments.map((comment, index) => [comment.id.slice(-12), `comment ${index + 1}`]))
}

const COMPARED = {
	artifact_comments: (side: Side) => commentsSql(side.task),
	'exported messages': (side: Side) => exportsSql(side.session),
	queued_messages: (side: Side) => queuedSql(side.session),
}

async function compare(tui: Side, web: Side) {
	const report: string[] = []
	let mismatches = 0
	const [tuiPlaces, webPlaces] = await Promise.all([placesOf(tui), placesOf(web)])
	for (const [table, sql] of Object.entries(COMPARED)) {
		const [tuiRows, webRows] = await Promise.all([
			query<Record<string, unknown>>(sql(tui)),
			query<Record<string, unknown>>(sql(web)),
		])
		report.push(`  ${table}: ${tuiRows.length} row(s) from the TUI, ${webRows.length} from the web`)
		if (tuiRows.length !== webRows.length) mismatches++
		for (let index = 0; index < Math.max(tuiRows.length, webRows.length); index++) {
			const a = masked(tuiRows[index] ?? {}, tuiPlaces)
			const b = masked(webRows[index] ?? {}, webPlaces)
			for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
				const same = JSON.stringify(a[key]) === JSON.stringify(b[key])
				if (!same) mismatches++
				report.push(
					`    ${same ? 'same' : 'DIFF'} ${table}[${index}].${key}: ${JSON.stringify(a[key])}${same ? '' : ` vs ${JSON.stringify(b[key])}`}`,
				)
			}
		}
	}
	console.log(report.join('\n'))
	await Bun.write(join(OUT, 'comparison.txt'), `${report.join('\n')}\n`)
	check(mismatches === 0, 'the TUI and the web left the same rows, column by column')
}

const runId = new Date().toISOString().replace(/\D/gu, '').slice(0, 14)
console.log(`review journey ${runId} on devstack ${status.id}`)
mkdirSync(OUT, { recursive: true })
await cliSignIn()
try {
	step(reuse ? 'reuse the two tasks' : 'seed the TUI and web tasks, each with plan.md and a session')
	const [tuiSide, webSide] = reuse
		? await Promise.all([reused(reuse[0] ?? ''), reused(reuse[1] ?? '')])
		: await Promise.all([seed(runId), seed(runId)])
	await tuiJourney(tuiSide)
	await webJourney(webSide)
	step('compare the TUI and web end states')
	await compare(tuiSide, webSide)
	console.log('PASS')
} catch (error) {
	if (error instanceof WaitTimeout) console.log(error.lastScreen.join('\n'))
	console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`)
	process.exit(1)
}
