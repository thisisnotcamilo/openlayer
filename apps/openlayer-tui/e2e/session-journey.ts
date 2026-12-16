#!/usr/bin/env bun
/**
 * Slice A's journey against a devstack, through the real TUI and then the web, ending in the
 * same database state from both (ADR 0002).
 *
 * The TUI signs in (or reuses its session file), opens a freshly seeded task, follows its
 * session's live text, approves its Bash call, queues a message while the agent runs, and sends
 * one when it is idle. The web does the same on a second, identical task. The script asserts
 * the TUI's screen at each step and compares the two sessions' rows field by field.
 *
 * Needs: the stack running (test-it-locally skill), the shared test user in the root `.env`
 * (`DEVSTACK_LOCAL_USER_EMAIL`, `DEVSTACK_LOCAL_USER_PASSWORD`), and that user's daemon online.
 * The CLI seeds the tasks; it signs in through the browser too when it has no login yet.
 *
 *   bun apps/openlayer-tui/e2e/session-journey.ts [--stack-root DIR] [--keep]
 *
 * `--keep` leaves the TUI run up as `tmux-journey` after a failure.
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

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

const repoRoot = resolve(import.meta.dir, '../../..')
const args = Bun.argv.slice(2)
const keep = args.includes('--keep')
const stackFlag = args.indexOf('--stack-root')
const stackRoot = resolve(stackFlag === -1 ? repoRoot : (args[stackFlag + 1] ?? ''))
if (stackFlag !== -1 && args[stackFlag + 1] === undefined) throw new Error('--stack-root needs a directory')

// The approved command sleeps, so the agent is still running when the queued message goes out.
const PROMPT =
	'Write about 400 words on how tide pools form, as plain prose. Then run exactly this one Bash command: touch journey-marker.txt && sleep 20. Then reply with one sentence saying it ran.'
const QUEUED_TEXT = 'After that, add one sentence about sea stars.'
const IDLE_TEXT = 'Reply with one short sentence about the moon.'
const AGENT_MS = 180_000

interface Status {
	id: string
	routes: { ui: string; auth: string; api: string; sync: string }
}

const status = JSON.parse(
	await run(['bun', '--bun', 'run', 'devstack', 'status', '--json'], { cwd: stackRoot }),
) as Status
const email = Bun.env.DEVSTACK_LOCAL_USER_EMAIL
const password = Bun.env.DEVSTACK_LOCAL_USER_PASSWORD
if (!email || !password) throw new Error('DEVSTACK_LOCAL_USER_EMAIL and _PASSWORD must be in the root .env')

function step(message: string) {
	console.log(`- ${message}`)
}

function check(ok: boolean, what: string): asserts ok {
	if (!ok) throw new Error(`check failed: ${what}`)
	console.log(`  ok: ${what}`)
}

// The database

async function query<T>(sql: string): Promise<T[]> {
	const output = await run(
		[
			'docker',
			'compose',
			'exec',
			'-T',
			'postgres',
			'psql',
			'-U',
			'postgres',
			'electric',
			'-At',
			'-c',
			`select coalesce(json_agg(t), '[]') from (${sql}) t`,
		],
		{ cwd: stackRoot },
	)
	return JSON.parse(output) as T[]
}

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`

async function sessionStatus(session: string): Promise<string | undefined> {
	return (await query<{ status: string }>(`select status from sessions where id = ${literal(session)}`))[0]?.status
}

function untilStatus(session: string, wanted: string, what: string) {
	return waitUntil(async () => ((await sessionStatus(session)) === wanted ? true : undefined), what, AGENT_MS)
}

function untilUserMessage(session: string, text: string) {
	return waitUntil(
		async () =>
			(
				await query<{ id: string }>(
					`select id from conversation_events where session_id = ${literal(session)} and role = 'user' and event_type = 'message' and content = ${literal(text)}`,
				)
			)[0]?.id,
		`the event of "${text}"`,
		AGENT_MS,
	)
}

// The browser, scoped to this stack as the test-it-locally skill says

const browserEnvironment = {
	...Bun.env,
	AGENT_BROWSER_SESSION: `openlayer-${status.id}`,
	AGENT_BROWSER_PROFILE: join(Bun.env.HOME ?? '', '.agent-browser', 'profiles', `openlayer-${status.id}`),
}

async function browser(...command: string[]): Promise<string> {
	const child = Bun.spawn([join(repoRoot, 'node_modules/.bin/agent-browser'), ...command], {
		env: browserEnvironment,
		stdout: 'pipe',
		stderr: 'pipe',
	})
	const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
	// Never echo the command: it may carry the test user's credentials.
	if (code !== 0) throw new Error(`agent-browser ${command[0]} failed (${code}): ${stdout.trim()}`)
	return stdout
}

const path = async () => new URL((await browser('get', 'url')).trim()).pathname

/** The ref of the first interactive element whose snapshot line matches `pattern`. */
async function refOf(pattern: RegExp): Promise<string | undefined> {
	const line = (await browser('snapshot', '-i')).split('\n').find((candidate) => pattern.test(candidate))
	return line?.match(/\[ref=(e\d+)/u)?.[1]
}

async function clickRef(pattern: RegExp, what: string) {
	const ref = await waitUntil(() => refOf(pattern), what, 30_000)
	await browser('click', `@${ref}`)
}

/** Approves a device code as the test user in Zitadel's Login UI v2, signing in if needed. */
async function approveDevice(code: string) {
	await browser('open', `${status.routes.auth}/ui/v2/login/device?user_code=${code}`)
	for (let attempt = 0; attempt < 12; attempt++) {
		await Bun.sleep(1_500)
		const at = await path()
		if (at.endsWith('/signedin')) return
		if (at.endsWith('/device')) await browser('find', 'role', 'button', 'click', '--name', 'Continue')
		else if (at.endsWith('/device/consent')) await browser('find', 'role', 'button', 'click', '--name', 'Allow')
		else if (at.endsWith('/accounts')) await browser('find', 'role', 'button', 'click', '--name', email ?? '')
		else if (at.endsWith('/loginname')) {
			await browser('find', 'role', 'textbox', 'fill', email ?? '')
			await browser('press', 'Enter')
		} else if (at.endsWith('/password')) {
			await browser('find', 'first', 'input[type=password]', 'fill', password ?? '')
			await browser('press', 'Enter')
		}
	}
	throw new Error(`the device approval stopped at ${await path()}`)
}

// The CLI seeds tasks and sessions, as the test-it-locally skill does

const caddyData = (await run(['caddy', 'environ'])).match(/^caddy\.AppDataDir=(.*)$/mu)?.[1]
const cliEnvironment = {
	...Bun.env,
	OPENLAYER_API_ORIGIN: status.routes.api,
	OPENLAYER_SYNC_ORIGIN: status.routes.sync,
	OPENLAYER_APP_ORIGIN: status.routes.ui,
	OPENLAYER_HOME: join(Bun.env.HOME ?? '', '.openlayer', `openlayer-${status.id}`),
	NODE_EXTRA_CA_CERTS: `${caddyData}/pki/authorities/local/root.crt`,
}

async function cli(...command: string[]): Promise<Record<string, unknown>> {
	const child = Bun.spawn(['bun', '--bun', 'apps/cli/src/index.ts', '--local', ...command], {
		cwd: repoRoot,
		env: cliEnvironment,
		stdout: 'pipe',
		stderr: 'pipe',
	})
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	if (code !== 0) throw new Error(`openlayer ${command.slice(0, 3).join(' ')} failed (${code}): ${stderr.trim()}`)
	return JSON.parse(stdout) as Record<string, unknown>
}

async function cliSignIn() {
	if (existsSync(join(cliEnvironment.OPENLAYER_HOME, 'session-local.json'))) return
	step('sign the CLI in to seed tasks')
	const child = Bun.spawn(['bun', '--bun', 'apps/cli/src/index.ts', '--local', 'login'], {
		cwd: repoRoot,
		env: cliEnvironment,
		stdout: 'pipe',
		stderr: 'pipe',
	})
	let printed = ''
	const reader = child.stdout.getReader()
	const decoder = new TextDecoder()
	let code: string | undefined
	while (!code) {
		const { value, done } = await reader.read()
		if (done) throw new Error('openlayer login ended before printing a device code')
		printed += decoder.decode(value)
		code = printed.match(/user_code=([A-Z]{4}-[A-Z]{4})/u)?.[1]
	}
	await approveDevice(code)
	check((await child.exited) === 0, 'the CLI signed in')
}

async function seed(runId: string): Promise<Seeded> {
	const created = (await cli(
		'api',
		'tasks',
		'create',
		'--name',
		`Journey ${runId}`,
		'--default-working-directory',
		'/tmp',
		'--worktree-timing',
		'never',
	)) as { task: { id: string } }
	const host = await query<{ host_id: string }>(
		`select h.host_id from online_hosts h join users u on u.id = h.user_id where u.email = ${literal(email ?? '')}`,
	)
	if (!host[0]) throw new Error("the test user's daemon is not online; start the stack with its credential")
	const workDirectory = `/tmp/openlayer-tui-journey/${runId}`
	await run(['mkdir', '-p', workDirectory])
	const launched = (await cli(
		'api',
		'sessions',
		'launch',
		'--task-id',
		JSON.stringify(created.task.id),
		'--title',
		JSON.stringify('Journey session'),
		'--text',
		PROMPT,
		'--working-directory',
		workDirectory,
		'--host-id',
		host[0].host_id,
		'--coding-agent',
		'claude',
		'--provider',
		'anthropic',
		'--model',
		'haiku',
		'--permissions-mode',
		'default',
	)) as { session: { id: string } }
	return { task: created.task.id, session: launched.session.id }
}

// The TUI

/**
 * Counts the distinct frames that show the live text block, polling as fast as tmux answers:
 * the model's text can arrive within a few hundred milliseconds, too fast for a 100 ms poll.
 */
async function liveTextFrames(tui: Terminal): Promise<number> {
	const deadline = Date.now() + 60_000
	const seen = new Set<string>()
	for (;;) {
		const screen = (await tui.capture()).join('\n')
		if (screen.includes('▍')) seen.add(screen)
		else if (seen.size > 0) return seen.size
		if (Date.now() > deadline) return seen.size
	}
}

const count = (lines: string[], text: string) => lines.filter((line) => line.includes(text)).length

/** Signs the TUI in if needed, then seeds the task so its session's live text is still to come. */
async function tuiJourney(runId: string): Promise<Seeded> {
	const tuiFile = join(Bun.env.HOME ?? '', '.openlayer', 'openlayer', `tui-session-devstack-${status.id}.json`)
	if ((await listTerminals()).includes('tmux-journey')) await attachTerminal('tmux-journey').stop()
	const binary = join(Bun.env.CARGO_TARGET_DIR ?? join(repoRoot, 'target'), 'debug', 'openlayer-tui')
	await run(['cargo', 'build', '-p', 'openlayer-tui'], { cwd: repoRoot })
	const devstack = await devstackRun(stackRoot)
	const tui = await launchTerminal('tmux', {
		id: 'journey',
		cwd: '/tmp',
		command: [binary, ...devstack.args],
		environment: { ...forwardedEnvironment(Bun.env), ...devstack.environment },
		size: { columns: 160, rows: 48 },
	})
	try {
		if (!existsSync(tuiFile)) await tuiSignIn(tui, tuiFile)
		await waitForScreen(tui, 'Your tasks', 'Home', 15_000)
		step('seed the TUI task and its session')
		const seeded = await seed(runId)
		await tuiSteps(tui, runId, seeded.session)
		await tui.stop()
		return seeded
	} catch (error) {
		if (!keep) await tui.stop()
		throw error
	}
}

async function tuiSignIn(tui: Terminal, tuiFile: string) {
	step('TUI: sign in with a device code')
	await waitForScreen(tui, 'Press Enter to sign in', 'the sign-in panel', 15_000)
	await tui.send('Enter')
	const panel = await waitForScreen(tui, /user_code=[A-Z]{4}-[A-Z]{4}/u, 'the device link', 15_000)
	const link = panel.find((line) => line.includes('user_code='))
	check(/https:\/\/auth\.\S+user_code=[A-Z]{4}-[A-Z]{4} /u.test(`${link} `), 'the device link is on one line')
	const code = /user_code=([A-Z]{4}-[A-Z]{4})/u.exec(panel.join('\n'))?.[1] ?? ''
	await approveDevice(code)
	await waitUntil(async () => existsSync(tuiFile) || undefined, 'the TUI session file', 15_000)
	const mode = (await Bun.file(tuiFile).stat()).mode & 0o777
	check(mode === 0o600, `${tuiFile} is written with mode 0600`)
	const credentials = await query(
		`select 1 from credentials where kind = 'session' and client_kind = 'tui' and revoked_at is null`,
	)
	check(credentials.length > 0, "a live credentials row with client_kind 'tui' exists")
}

async function tuiSteps(tui: Terminal, runId: string, session: string) {
	step('TUI: Home lists the new task first, live')
	await waitForScreen(tui, `▌ Journey ${runId}`, 'the new task under the cursor at the top of Home', 20_000)
	await tui.send('Enter')

	step('TUI: the task opens on its session list')
	await waitForScreen(tui, 'Journey session', 'the session list', 20_000)
	await tui.send('Enter')

	step('TUI: the live text streams, then hands off to the saved row')
	const growing = await liveTextFrames(tui)
	check(growing >= 2, `live token text grew over ${growing} frames with its typing mark`)
	const waiting = await waitForScreen(tui, 'Waiting for approval: Bash touch', 'the approval bar', AGENT_MS)
	check(!waiting.some((line) => line.includes('▍')), 'the live block left once its saved row arrived')
	check(count(waiting, PROMPT.slice(0, 60)) === 1, 'the prompt shows once')

	step('TUI: approve the Bash call with y')
	await tui.send('y')
	await waitUntil(
		async () =>
			(await query<{ status: string }>(`select status from approvals where session_id = ${literal(session)}`))[0]
				?.status === 'approved' || undefined,
		'the approval row to be approved',
		30_000,
	)
	console.log('  ok: the approvals row is approved')

	step('TUI: queue a message while the agent runs')
	await tui.send('i')
	await tui.type(QUEUED_TEXT)
	await tui.send('Enter')
	await waitForScreen(
		tui,
		/1 queued message\n.*◷ After that, add one sentence about sea stars\. · queued/u,
		'the queued row',
		15_000,
	)
	console.log('  ok: the queued row shows docked on the composer')
	const queuedEvent = await untilUserMessage(session, QUEUED_TEXT)
	const queuedRow = await query<{ id: string; status: string }>(
		`select id, status from queued_messages where session_id = ${literal(session)}`,
	)
	check(queuedRow.length === 1 && queuedRow[0]?.id === queuedEvent, 'the queued row and its event share one id')
	await untilStatus(session, 'ready_for_input', 'the session to be idle after the queued message')
	const afterQueue = await waitForScreen(
		tui,
		(lines) => !lines.some((line) => line.includes('queued')) && count(lines, QUEUED_TEXT) === 1,
		'the queued message as one saved row',
		15_000,
	)
	check(!afterQueue.some((line) => line.startsWith('  › ')), 'no pending row stays under the transcript')

	step('TUI: send a message while the agent is idle')
	await tui.send('i')
	await tui.type(IDLE_TEXT)
	await tui.send('Enter')
	await untilUserMessage(session, IDLE_TEXT)
	await waitUntil(
		async () => ((await sessionStatus(session)) !== 'ready_for_input' ? true : undefined),
		'the agent to start',
		30_000,
	).catch(() => undefined)
	await untilStatus(session, 'ready_for_input', 'the session to be idle after the idle message')
	const reply = (
		await query<{ content: string }>(
			`select content from conversation_events where session_id = ${literal(session)} and role = 'assistant' and event_type = 'message' order by created_at desc limit 1`,
		)
	)[0]?.content
	const replyStart = (reply ?? '').split('\n')[0]?.slice(0, 40) ?? ''
	const final = await waitForScreen(tui, (lines) => count(lines, replyStart) === 1, "the agent's reply", 15_000)
	check(count(final, IDLE_TEXT) === 1, 'the idle message shows once')
	check(count(final, QUEUED_TEXT) === 1, 'the queued message shows once')
	check(count(final, replyStart) === 1, "the agent's last reply shows once")
	check(!final.some((line) => line.startsWith('  › ')), 'no pending row stays under the transcript')
	await Bun.write('/tmp/tui-gate3/journey-final-screen.txt', `${final.join('\n')}\n`)

	step('TUI: quit with :q')
	await tui.send(':')
	await tui.type('q')
	await tui.send('Enter')
	const exit = await waitUntil(() => tui.exitStatus(), 'the TUI to exit', 10_000)
	check(exit === 0, 'the TUI exited with status 0')
}

// The web, on the second task

async function webJourney(session: string) {
	await browser('open', `${status.routes.ui}/sessions/${session}`)
	await Bun.sleep(3_000)
	// The hotkeys guide opens over the page on a profile's first visit.
	const guide = await refOf(/heading "Hotkeys guide"/u)
	if (guide) await browser('press', 'Escape')

	step('web: approve the Bash call')
	await clickRef(/button "APPROVE A" \[/u, 'the approve button')
	await waitUntil(
		async () =>
			(await query<{ status: string }>(`select status from approvals where session_id = ${literal(session)}`))[0]
				?.status === 'approved' || undefined,
		'the approval row to be approved',
		30_000,
	)

	step('web: queue a message while the agent runs')
	await clickRef(/editable \[tabindex, contenteditable\]/u, 'the composer')
	await browser('keyboard', 'type', QUEUED_TEXT)
	await clickRef(/button "Queue" \[/u, 'the queue button')
	await untilUserMessage(session, QUEUED_TEXT)
	await untilStatus(session, 'ready_for_input', 'the session to be idle after the queued message')

	step('web: send a message while the agent is idle')
	await clickRef(/editable \[tabindex, contenteditable\]/u, 'the composer')
	await browser('keyboard', 'type', IDLE_TEXT)
	await clickRef(/button "Send" \[/u, 'the send button')
	await untilUserMessage(session, IDLE_TEXT)
	await waitUntil(
		async () => ((await sessionStatus(session)) !== 'ready_for_input' ? true : undefined),
		'the agent to start',
		30_000,
	).catch(() => undefined)
	await untilStatus(session, 'ready_for_input', 'the session to be idle after the idle message')
	await browser('screenshot', '/tmp/tui-gate3/journey-web-final.png')
}

// The comparison (ADR 0002)

/**
 * Columns left out of the comparison: row ids and timestamps, ids of things each run creates
 * (its task, session, tool call), and what the model writes or measures, which differs between
 * any two runs of the same prompt.
 */
const AGENT_AUTHORED = new Set([
	'coding_agent_session_id',
	'coding_agent_event_id',
	'tool_use_id',
	'num_events',
	'context_window_tokens',
	'total_cost_usd',
	'model_usage',
	'applied_usage_report_keys',
	'summary',
	'structured_summary',
	'next_step_suggestions',
	'input_tokens',
	'output_tokens',
])
const RUN_IDS = new Set(['id', 'task_id', 'session_id'])

function comparable(row: Record<string, unknown>): Record<string, unknown> {
	const kept = Object.entries(row).filter(
		([key]) => !RUN_IDS.has(key) && !AGENT_AUTHORED.has(key) && !key.endsWith('_at'),
	)
	return Object.fromEntries(
		// The tool call's description is written by the model; the command is what was approved.
		kept.map(([key, value]) =>
			key === 'tool_input' ? [key, (value as { command?: string } | null)?.command] : [key, value],
		),
	)
}

/** One side of the comparison: the seeded task and its session. */
interface Seeded {
	task: string
	session: string
}

const TABLES = {
	tasks: ({ task }: Seeded) => `select * from tasks where id = ${literal(task)}`,
	sessions: ({ session }: Seeded) => `select * from sessions where id = ${literal(session)}`,
	approvals: ({ session }: Seeded) =>
		`select * from approvals where session_id = ${literal(session)} order by created_at`,
	queued_messages: ({ session }: Seeded) =>
		`select * from queued_messages where session_id = ${literal(session)} order by created_at`,
	'user messages': ({ session }: Seeded) =>
		`select * from conversation_events where session_id = ${literal(session)} and role = 'user' and event_type = 'message' order by created_at`,
}

async function compare(tui: Seeded, web: Seeded) {
	let mismatches = 0
	for (const [table, sql] of Object.entries(TABLES)) {
		const [tuiRows, webRows] = await Promise.all([
			query<Record<string, unknown>>(sql(tui)),
			query<Record<string, unknown>>(sql(web)),
		])
		console.log(`  ${table}: ${tuiRows.length} row(s) from the TUI, ${webRows.length} from the web`)
		if (tuiRows.length !== webRows.length) mismatches++
		for (const [index, tuiRow] of tuiRows.entries()) {
			const a = comparable(tuiRow)
			const b = comparable(webRows[index] ?? {})
			for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
				const same = JSON.stringify(a[key]) === JSON.stringify(b[key])
				if (!same) mismatches++
				console.log(
					`    ${same ? 'same' : 'DIFF'} ${table}[${index}].${key}: ${JSON.stringify(a[key])}${same ? '' : ` vs ${JSON.stringify(b[key])}`}`.slice(
						0,
						220,
					),
				)
			}
		}
	}
	check(mismatches === 0, 'the TUI and the web left the same rows, field by field')
}

const runId = new Date().toISOString().replace(/\D/gu, '').slice(0, 14)
console.log(`session journey ${runId} on devstack ${status.id}`)
await run(['mkdir', '-p', '/tmp/tui-gate3'])
await cliSignIn()
try {
	const tuiSide = await tuiJourney(runId)
	step('seed the identical web task and its session')
	const webSide = await seed(runId)
	await webJourney(webSide.session)
	step('compare the TUI and web end states')
	await compare(tuiSide, webSide)
	console.log('PASS')
} catch (error) {
	if (error instanceof WaitTimeout) console.log(error.lastScreen.join('\n'))
	console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`)
	process.exit(1)
}
