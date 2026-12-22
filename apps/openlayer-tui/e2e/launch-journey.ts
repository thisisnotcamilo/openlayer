#!/usr/bin/env bun
/**
 * Slice C's journey against a devstack, through the real TUI and then the web, ending in the
 * same database state from both (ADR 0002, ADR 0024).
 *
 * Each side launches a freeform task, sends it a second message, forks from that message, and
 * launches a second session on the task. The fork is asked which codewords it knows, so its
 * answer proves that it kept what came before the fork point and nothing after it.
 *
 * Needs what `session-journey.ts` needs. Each run starts six short Haiku sessions.
 *
 *   bun apps/openlayer-tui/e2e/launch-journey.ts [--stack-root DIR] [--keep]
 *
 * To debug the web side alone, pass `--reuse-tui` the JSON a run prints after its TUI side.
 */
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
	waitForStableScreen,
	waitUntil,
} from './terminal-driver'

const args = Bun.argv.slice(2)
const keep = args.includes('--keep')
const stackRoot = stackRootOf(args)
const AGENT_MS = 180_000
const DIRECTORY = '/tmp/openlayer-tui-launch'

const FIRST = 'Remember the codeword PELICAN. Reply with only the word ready.'
const SECOND = 'Remember the codeword HERON too. Reply with only the word ready.'
const FORK = 'List every codeword I told you to remember, and nothing else.'
const SESSION = 'Reply with only the word hello.'

const { status, query, untilStatus, browser, refOf, clickRef, openSession, tuiSignIn } = await openDevstack(stackRoot)

interface Side {
	task: string
	first: string
	fork: string
	session: string
}

const idle = (session: string) => untilStatus(session, 'ready_for_input', `session ${session} to be idle`, AGENT_MS)

/** The one session whose first message is `text`, launched after `since`. */
async function launched(text: string, since: number): Promise<{ id: string; task: string }> {
	return waitUntil(
		async () =>
			(
				await query<{ id: string; task: string }>(
					`select id, task_id as task from sessions where prompt = ${literal(text)} and created_at > ${since}`,
				)
			)[0],
		`the session of "${text}"`,
		30_000,
	)
}

/** Only the fork may say what it knows; the words are matched, not the sentence around them. */
async function checkMemory(session: string) {
	const [reply] = await query<{ content: string }>(
		`select content from conversation_events where session_id = ${literal(session)} and role = 'assistant' and event_type = 'message' order by created_at desc limit 1`,
	)
	const said = reply?.content ?? ''
	check(said.includes('PELICAN'), `the fork knows the codeword from before the fork point: ${said}`)
	check(!said.includes('HERON'), 'the fork does not know the codeword of the message it forked from')
}

async function command(tui: Terminal, line: string) {
	await tui.send(':')
	await tui.type(line)
	await tui.send('Enter')
}

/** Esc and the next key sent together read as alt and that key. */
async function leaveBox(tui: Terminal) {
	await tui.send('Escape')
	await waitForScreen(tui, '-- NORMAL --', "the box's normal mode")
	await tui.send('q')
	await waitForScreen(tui, 'S launch', 'the launch settings')
}

/** A key on the wrong setting would change what is launched, so the cursor is read after each. */
async function moveTo(tui: Terminal, setting: string) {
	for (let row = 0; row < 4; row++) {
		if ((await waitForStableScreen(tui)).some((line) => line.startsWith(`▌ ${setting}`))) return
		await tui.send('j')
	}
	throw new Error(`the cursor did not reach ${setting}`)
}

/** The agent may think before it answers, so the message is not a fixed number of rows up. */
async function moveToMessage(tui: Terminal, text: string) {
	for (let row = 0; row < 10; row++) {
		const lines = await waitForStableScreen(tui)
		if (lines.some((line) => line.startsWith('▌') && line.includes(text.slice(0, 40)))) return
		await tui.send('k')
	}
	throw new Error(`the cursor did not reach "${text}"`)
}

async function setDirectory(tui: Terminal) {
	await tui.send('Enter')
	await waitForScreen(tui, 'Enter keeps the directory', 'the directory editor')
	await tui.send('C-u')
	await tui.type(DIRECTORY)
	await tui.send('Enter')
	await waitForScreen(tui, new RegExp(`Directory\\s+${DIRECTORY}`, 'u'), 'the typed directory')
}

/** Haiku 4.5 takes no effort level. The web sends one for Haiku 5.5, which `sessions.launch` refuses. */
async function pickHaiku(tui: Terminal) {
	for (let choice = 0; choice < 20; choice++) {
		if ((await waitForStableScreen(tui)).some((line) => /Model\s+Haiku 4\.5/u.test(line))) return
		await tui.send('l')
	}
	throw new Error('Haiku 4.5 is not offered')
}

async function tuiJourney(): Promise<Side> {
	if ((await listTerminals()).includes('tmux-launch')) await attachTerminal('tmux-launch').stop()
	const binary = join(Bun.env.CARGO_TARGET_DIR ?? join(repoRoot, 'target'), 'debug', 'openlayer-tui')
	await run(['cargo', 'build', '-p', 'openlayer-tui'], { cwd: repoRoot })
	const devstack = await devstackRun(stackRoot)
	const tui = await launchTerminal('tmux', {
		id: 'launch',
		cwd: '/tmp',
		command: [binary, ...devstack.args],
		environment: { ...forwardedEnvironment(Bun.env), ...devstack.environment },
		size: { columns: 160, rows: 48 },
	})
	try {
		await tuiSignIn(tui)
		await waitForScreen(tui, 'Your tasks', 'Home', 15_000)
		const side = await tuiSteps(tui)
		await tui.stop()
		return side
	} catch (error) {
		if (!keep) await tui.stop()
		throw error
	}
}

async function tuiSteps(tui: Terminal): Promise<Side> {
	const since = Date.now()
	step('TUI: launch a freeform task with :new')
	await command(tui, 'new')
	await waitForScreen(tui, /Model\s+\S+.*Claude Code/u, 'the launch defaults', 15_000)
	await tui.type(FIRST)
	await leaveBox(tui)
	await tui.send('h')
	await waitForScreen(tui, /▌ Workflow\s+Freeform/u, 'the freeform workflow')
	await moveTo(tui, 'Directory')
	await setDirectory(tui)
	await moveTo(tui, 'Model')
	await pickHaiku(tui)
	await tui.send('S')
	const first = await launched(FIRST, since)
	await waitForScreen(tui, FIRST, "the new session's screen", 15_000)
	await idle(first.id)

	step('TUI: send a second message')
	await tui.send('i')
	await tui.type(SECOND)
	await tui.send('Enter')
	await waitUntil(
		async () =>
			(
				await query(
					`select 1 from conversation_events where session_id = ${literal(first.id)} and content = ${literal(SECOND)}`,
				)
			)[0],
		'the second message',
		30_000,
	)
	await Bun.sleep(2_000)
	await idle(first.id)

	step('TUI: fork from the second message with F')
	await waitForScreen(
		tui,
		(lines) => lines.filter((line) => /\bready\b/u.test(line)).length >= 4,
		'both answers',
		15_000,
	)
	await tui.send('G')
	await moveToMessage(tui, SECOND)
	await tui.send('F')
	await waitForScreen(tui, 'Fork from here', 'the fork box')
	await tui.send('C-u')
	await tui.type(FORK)
	await tui.send('Enter')
	const fork = await launched(FORK, since)
	await waitForScreen(tui, FORK, "the fork's screen", 15_000)
	await idle(fork.id)
	await waitForScreen(tui, /PELICAN[^.]*$/mu, "the fork's answer", 15_000)
	await checkMemory(fork.id)

	step('TUI: launch a second session on the task with :new-session')
	await command(tui, 'new-session')
	await waitForScreen(tui, 'New session · ', 'the launch screen', 15_000)
	await tui.type(SESSION)
	await leaveBox(tui)
	await moveTo(tui, 'Directory')
	await setDirectory(tui)
	await moveTo(tui, 'Model')
	await pickHaiku(tui)
	await tui.send('S')
	const session = await launched(SESSION, since)
	check(session.task === first.task && fork.task === first.task, 'the fork and the session are on the task')
	await idle(session.id)
	await tui.send('q')
	const list = await waitForScreen(
		tui,
		(lines) => lines.filter((line) => /^[▌ ] Idle /u.test(line)).length === 3,
		'three idle sessions in the list',
		15_000,
	)
	await Bun.write('/tmp/tui-launch-journey/tui-sessions.txt', `${list.join('\n')}\n`)
	await command(tui, 'q')
	const exit = await waitUntil(() => tui.exitStatus(), 'the TUI to exit', 10_000)
	check(exit === 0, `the TUI exited with status ${exit}`)
	return { task: first.task, first: first.id, fork: fork.id, session: session.id }
}

async function typeInto(pattern: RegExp, what: string, text: string) {
	await clickRef(pattern, what)
	await browser('press', 'Control+a')
	await browser('keyboard', 'type', text)
}

const EDITOR = /editable \[tabindex, contenteditable\]/u

/** A menu that is still fading takes the click meant for what is under it. */
const MENU_FADE_MS = 500
/** The page draws its controls again once its rows have synced, which drops their refs. */
const PAGE_LOAD_MS = 3_000

/** A page of the app, without the dev build's notice, which covers the controls at the bottom left. */
async function openPage(path: string) {
	await browser('open', `${status.routes.ui}${path}`)
	await Bun.sleep(PAGE_LOAD_MS)
	const notice = await refOf(/button "Dismiss development performance notice"/u)
	if (notice) await browser('click', `@${notice}`)
	await Bun.sleep(MENU_FADE_MS)
}

async function choose(menu: RegExp, choice: RegExp, what: string) {
	await clickRef(menu, `the ${what} menu`)
	await Bun.sleep(MENU_FADE_MS)
	await clickRef(choice, `the ${what}`)
	await Bun.sleep(MENU_FADE_MS)
}

async function webJourney(): Promise<Side> {
	const since = Date.now()
	step('web: launch the same task')
	await openPage('/tasks/new')
	await choose(/button "Workflow: /u, /menuitemradio "Freeform/u, 'workflow')
	await choose(/button "Model"/u, /menuitemradio "HAIKU 4\.5"/u, 'model')
	await choose(/button "Permission mode"/u, /menuitemradio "Default"/u, 'permission mode')
	await clickRef(/button "Working directory"/u, 'the working directory')
	await browser('keyboard', 'type', DIRECTORY)
	await Bun.sleep(1_000)
	await browser('press', 'Enter')
	await typeInto(EDITOR, 'the prompt', FIRST)
	// The launcher names the task a moment after the typing stops.
	await clickRef(/button "Edit task slug"/u, 'the generated slug')
	await browser('press', 'Escape')
	await clickRef(EDITOR, 'the prompt')
	await browser('press', 'Control+Enter')
	const first = await launched(FIRST, since)
	await idle(first.id)

	step('web: send a second message')
	await openSession(first.id)
	await clickRef(EDITOR, 'the composer')
	await browser('keyboard', 'type', SECOND)
	await clickRef(/button "Send" \[/u, 'the send button')
	await waitUntil(
		async () =>
			(
				await query(
					`select 1 from conversation_events where session_id = ${literal(first.id)} and content = ${literal(SECOND)}`,
				)
			)[0],
		'the second message',
		30_000,
	)
	await Bun.sleep(2_000)
	await idle(first.id)

	step('web: fork from the second message')
	await browser('press', 'Control+y')
	await typeInto(EDITOR, 'the fork text', FORK)
	await browser('press', 'Control+Enter')
	const fork = await launched(FORK, since)
	await idle(fork.id)
	await checkMemory(fork.id)

	step('web: launch a second session on the task')
	await openPage(`/sessions/draft?taskId=${first.task}`)
	await choose(/button "OPUS/u, /menuitemradio "HAIKU 4\.5"/u, 'model')
	await choose(/button "Permission mode"/u, /menuitemradio "Default"/u, 'permission mode')
	await clickRef(EDITOR, 'the prompt')
	await browser('keyboard', 'type', SESSION)
	await clickRef(/button "Launch draft"/u, 'the launch button')
	const session = await launched(SESSION, since)
	await idle(session.id)
	return { task: first.task, first: first.id, fork: fork.id, session: session.id }
}

/** Differs between two runs of one prompt: what the agent writes or measures, and ids and times. */
const MASKED = new Set([
	'id',
	'task_id',
	'session_id',
	'forked_from_session_id',
	'coding_agent_session_id',
	'coding_agent_event_id',
	'fork_data',
	'num_events',
	'context_window_tokens',
	'total_cost_usd',
	'model_usage',
	'applied_usage_report_keys',
	'summary',
	'structured_summary',
	'next_step_suggestions',
])

/** The random end of a slug, and the count of forks that ever had this title on the server. */
function withoutRunMarks(key: string, value: unknown): unknown {
	if (key === 'slug') return String(value).replace(/-[a-z0-9]{6}$/u, '-*')
	if (key === 'title' && typeof value === 'string') return value.replace(/\(fork \d+\)$/u, '(fork *)')
	return value
}

function comparable(row: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(row)
			.filter(([key]) => !MASKED.has(key) && !key.endsWith('_at'))
			.map(([key, value]) => [key, withoutRunMarks(key, value)]),
	)
}

const session = (id: string) => `select * from sessions where id = ${literal(id)}`
const messages = (id: string) =>
	`select * from conversation_events where session_id = ${literal(id)} and role = 'user' and event_type = 'message' order by created_at, id`

const TABLES = {
	task: (side) => `select * from tasks where id = ${literal(side.task)}`,
	'task.md': (side) =>
		`select file_name, content from artifacts where task_id = ${literal(side.task)} order by file_name`,
	'task launch': (side) =>
		`select first_session_id = ${literal(side.first)} as first from task_launches where task_id = ${literal(side.task)}`,
	'first session': (side) => session(side.first),
	'its messages': (side) => messages(side.first),
	fork: (side) => session(side.fork),
	'fork source': (side) =>
		`select forked_from_session_id = ${literal(side.first)} as from_first from sessions where id = ${literal(side.fork)}`,
	"the fork's messages": (side) => messages(side.fork),
	'second session': (side) => session(side.session),
	'its message': (side) => messages(side.session),
}

async function compare(tui: Side, web: Side) {
	const differences: string[] = []
	let fields = 0
	for (const [table, sql] of Object.entries(TABLES)) {
		const [tuiRows, webRows] = await Promise.all([
			query<Record<string, unknown>>(sql(tui)),
			query<Record<string, unknown>>(sql(web)),
		])
		if (tuiRows.length !== webRows.length) {
			differences.push(`${table}: ${tuiRows.length} row(s) from the TUI, ${webRows.length} from the web`)
		}
		for (const [index, tuiRow] of tuiRows.entries()) {
			const a = comparable(tuiRow)
			const b = comparable(webRows[index] ?? {})
			for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
				fields++
				if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
					differences.push(
						`${table}[${index}].${key}: ${JSON.stringify(a[key])} vs ${JSON.stringify(b[key])}`,
					)
				}
			}
		}
	}
	for (const difference of differences) console.log(`  DIFF ${difference}`)
	check(differences.length === 0, `the TUI and the web left the same rows, over ${fields} fields`)
}

console.log(`launch journey on devstack ${status.id}`)
await run(['mkdir', '-p', '/tmp/tui-launch-journey', DIRECTORY])
try {
	// The two sides use the same prompts, so the web starts once the TUI's sessions are read.
	const reuse = args.indexOf('--reuse-tui')
	const tuiSide = reuse === -1 ? await tuiJourney() : (JSON.parse(args[reuse + 1] ?? '') as Side)
	console.log(`  TUI side: ${JSON.stringify(tuiSide)}`)
	const webSide = await webJourney()
	step('compare the TUI and web end states')
	await compare(tuiSide, webSide)
	console.log('PASS')
} catch (error) {
	if (error instanceof WaitTimeout) console.log(error.lastScreen.filter((line) => line.trim()).join('\n'))
	await browser('screenshot', '/tmp/tui-launch-journey/web-last.png').catch(() => undefined)
	console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`)
	process.exit(1)
}
