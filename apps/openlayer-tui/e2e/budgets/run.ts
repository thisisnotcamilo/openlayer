#!/usr/bin/env bun
/**
 * The slice A budget checks of ADR 0005. Each runs the shipped release binary on a
 * pseudo-terminal with `--server` at the local replay server (ADR 0014), reads its timing log,
 * prints the number and its budget, and exits non-zero when any budget is exceeded.
 *
 * Usage: bun apps/openlayer-tui/e2e/budgets/run.ts [--binary PATH] [cold-start] [session-readable]
 *        [follow]
 * `follow` is one run that yields key to frame, live update to frame, and memory. With no
 * budget named, all run. `check:tui-budgets` builds the binary first.
 */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { type Fixture, buildFixture } from './fixture'
import { type ReplayServer, startReplayServer } from './replay-server'
import { Screen } from './screen'
import { type TimingKind, type Verdict, formatVerdict, parseTimingLog, peakRssMb, verdict } from './stats'

const BUDGET_MS = { coldStart: 150, keyToFrame: 16, keyToFrameMax: 33, liveToFrame: 100, sessionReadable: 500 }
const BUDGET_MEMORY_MB = 400
const COLUMNS = 160
const ROWS = 48
/** One stream delta every 50 ms: a steady agent's token rate, and 20 live frames a second. */
const LIVE_INTERVAL_MS = 50
const COLD_START = { warmup: 2, samples: 20 }
const SESSION_READABLE = { warmup: 1, samples: 10 }
const KEYS = { warmup: 20, samples: 200, gapMs: 25 }
const LIVE_SECONDS = 10

const repoRoot = resolve(import.meta.dir, '../../../..')

async function until<T>(what: string, timeoutMs: number, probe: () => Promise<T | undefined>): Promise<T> {
	const deadline = performance.now() + timeoutMs
	while (performance.now() < deadline) {
		const value = await probe()
		if (value !== undefined) return value
		await Bun.sleep(10)
	}
	throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
}

type Context = { binary: string; server: ReplayServer; fixture: Fixture; dir: string }

let runs = 0

/**
 * One fresh TUI process on its own pseudo-terminal, with its own timing log and a saved session
 * for the replay server. Its output is drained as it comes, so a frame never waits on the reader.
 */
async function launch(context: Context, args: string[], wrap: string[] = []) {
	const name = `run-${++runs}`
	const home = join(context.dir, name)
	const log = join(context.dir, `${name}.timing.jsonl`)
	// The native app's server id of the base URL names the TUI's session file for it.
	const serverId = createHash('sha256').update(context.server.origin).digest('hex').slice(0, 16)
	await Bun.write(join(home, `tui-session-server-${serverId}.json`), JSON.stringify({ session: 'budget-session' }))
	await writeFile(log, '')
	const decoder = new TextDecoder()
	const screen = new Screen(COLUMNS, ROWS)
	let output = ''
	let waiters: { text: string; found: (at: number) => void }[] = []
	const spawnedAt = performance.now()
	const child = Bun.spawn([...wrap, context.binary, '--server', context.server.origin, ...args], {
		env: {
			PATH: Bun.env.PATH ?? '/usr/bin:/bin',
			HOME: home,
			TERM: 'xterm-256color',
			OPENLAYER_HOME: home,
			OPENLAYER_TUI_TIMING_LOG: log,
		},
		terminal: {
			cols: COLUMNS,
			rows: ROWS,
			data(_terminal, data: Uint8Array) {
				const at = performance.now()
				const text = decoder.decode(data, { stream: true })
				output += text
				screen.feed(text)
				if (waiters.length === 0) return
				const shown = screen.text()
				for (const waiter of waiters) if (shown.includes(waiter.text)) waiter.found(at)
				waiters = waiters.filter((waiter) => !shown.includes(waiter.text))
			},
		},
	})
	const samples = async (kind: TimingKind) =>
		parseTimingLog(await readFile(log, 'utf8'))
			.filter((line) => line.kind === kind)
			.map((line) => line.ms)
	return {
		samples,
		/** The first sample of `kind`, once the binary has written it. */
		first: (kind: TimingKind, timeoutMs = 10_000) =>
			until(`${kind} in ${log}`, timeoutMs, async () => (await samples(kind))[0]),
		/** Milliseconds from spawn to the output chunk that first showed `text` on the screen. */
		waitFor: (text: string, timeoutMs = 10_000) =>
			new Promise<number>((resolve, reject) => {
				if (screen.text().includes(text)) return resolve(performance.now() - spawnedAt)
				const timer = setTimeout(
					() => reject(new Error(`"${text}" not on screen after ${timeoutMs} ms:\n${screen.text()}`)),
					timeoutMs,
				)
				waiters.push({
					text,
					found: (at) => {
						clearTimeout(timer)
						resolve(at - spawnedAt)
					},
				})
			}),
		type: (text: string) => child.terminal?.write(text),
		exited: async () => {
			await child.exited
			return output
		},
		kill: async () => {
			child.kill()
			await child.exited
			child.terminal?.close()
		},
	}
}

async function coldStart(context: Context): Promise<Verdict[]> {
	const spawnToFrame: number[] = []
	const mainToFrame: number[] = []
	for (let i = 0; i < COLD_START.warmup + COLD_START.samples; i++) {
		const run = await launch(context, [])
		// Home's key hint is the frame's last line, so the chunk that completes it ends the frame.
		const external = await run.waitFor(':q quits')
		const internal = await run.first('first_frame')
		await run.kill()
		if (i >= COLD_START.warmup) {
			spawnToFrame.push(external)
			mainToFrame.push(internal)
		}
	}
	const gate = [{ label: 'p95', budget: BUDGET_MS.coldStart }]
	return [
		verdict(
			'cold start, spawn to frame',
			"spawn of a fresh process to the PTY chunk ending Home's first frame, measured by the harness (exec, dynamic loading, and about 10 ms of Bun PTY delivery included)",
			spawnToFrame,
			gate,
		),
		verdict(
			'cold start, main to frame',
			"main() entry to the first frame written, from the binary's timing log",
			mainToFrame,
			gate,
		),
	]
}

async function sessionReadable(context: Context, which: 'large' | 'oneTurn'): Promise<Verdict> {
	const samples: number[] = []
	for (let i = 0; i < SESSION_READABLE.warmup + SESSION_READABLE.samples; i++) {
		const run = await launch(context, [context.fixture.budgetTask])
		await run.waitFor('One-turn session')
		if (which === 'oneTurn') run.type('j')
		run.type('\r')
		const ms = await run.first('session_readable')
		await run.kill()
		if (i >= SESSION_READABLE.warmup) samples.push(ms)
	}
	return verdict(
		`session readable, ${which === 'large' ? 'p90 session' : 'one-turn session'}`,
		`Enter on the session list to the first frame with the loaded tail of a 1,500-event, 4.1 MB session${which === 'oneTurn' ? ' that is one turn' : ''}, in a fresh process`,
		samples,
		[{ label: 'max', budget: BUDGET_MS.sessionReadable }],
	)
}

/**
 * One process under `/usr/bin/time`: open the large session, let live text stream, move through
 * the transcript, keep streaming, then quit so time reports the peak RSS on the terminal.
 */
async function follow(context: Context): Promise<Verdict[]> {
	const wrap = ['/usr/bin/time', process.platform === 'darwin' ? '-l' : '-v']
	const run = await launch(context, [context.fixture.budgetTask], wrap)
	await run.waitFor('One-turn session')
	run.type('\r')
	await run.first('session_readable')
	const liveFrom = context.server.deltasWritten(context.fixture.large)
	await run.waitFor('streamed word')
	const press = async (count: number) => {
		for (let i = 0; i < count; i++) {
			run.type(i < count / 2 ? 'k' : 'j')
			await Bun.sleep(KEYS.gapMs)
		}
	}
	await press(KEYS.warmup)
	const warmKeys = (await run.samples('key_to_frame')).length
	const warmLive = (await run.samples('live_to_frame')).length
	await press(KEYS.samples)
	await Bun.sleep(LIVE_SECONDS * 1000)
	const keySamples = (await run.samples('key_to_frame')).slice(warmKeys)
	const liveSamples = (await run.samples('live_to_frame')).slice(warmLive)
	const deltas = context.server.deltasWritten(context.fixture.large) - liveFrom
	run.type(':q!\r')
	const rss = peakRssMb(await run.exited())

	if (keySamples.length < KEYS.samples) {
		throw new Error(`only ${keySamples.length} of ${KEYS.samples} keys drew a frame; the check measured nothing`)
	}
	if (liveSamples.length < 100) {
		throw new Error(`only ${liveSamples.length} live frames for ${deltas} stream deltas; live text did not draw`)
	}
	return [
		verdict(
			'keypress to frame',
			`one j or k read to its frame written, ${KEYS.gapMs} ms apart, in the large session with live text streaming`,
			keySamples,
			[
				{ label: 'p99', budget: BUDGET_MS.keyToFrame },
				{ label: 'max', budget: BUDGET_MS.keyToFrameMax },
			],
		),
		verdict(
			'live update to frame',
			`stream bytes received to the frame showing them, one delta every ${LIVE_INTERVAL_MS} ms (${deltas} deltas written)`,
			liveSamples,
			[{ label: 'p95', budget: BUDGET_MS.liveToFrame }],
		),
		verdict(
			'memory',
			'peak RSS of one process that opened the large session, moved through it, and streamed live text',
			[rss],
			[{ label: 'max', budget: BUDGET_MEMORY_MB }],
		),
	]
}

const CHECKS = ['cold-start', 'session-readable', 'follow'] as const
type Check = (typeof CHECKS)[number]

async function main() {
	const args = Bun.argv.slice(2)
	const binaryAt = args.indexOf('--binary')
	const binary = resolve(
		binaryAt === -1
			? join(Bun.env.CARGO_TARGET_DIR ?? join(repoRoot, 'target'), 'release', 'openlayer-tui')
			: (args.splice(binaryAt, 2)[1] ?? ''),
	)
	const unknown = args.filter((arg) => !(CHECKS as readonly string[]).includes(arg))
	if (unknown.length > 0) throw new Error(`unknown check ${unknown.join(' ')}; choose from ${CHECKS.join(', ')}`)
	const checks = new Set<Check>(args.length === 0 ? CHECKS : (args as Check[]))
	if (!(await Bun.file(binary).exists())) {
		throw new Error(`${binary} is missing; build it with cargo build --release -p openlayer-tui`)
	}

	const fixture = buildFixture()
	const server = startReplayServer(fixture, LIVE_INTERVAL_MS)
	const dir = await mkdtemp(join(tmpdir(), 'openlayer-tui-budgets-'))
	const context: Context = { binary, server, fixture, dir }
	const verdicts: Verdict[] = []
	try {
		if (checks.has('cold-start')) verdicts.push(...(await coldStart(context)))
		if (checks.has('session-readable')) {
			verdicts.push(await sessionReadable(context, 'large'), await sessionReadable(context, 'oneTurn'))
		}
		if (checks.has('follow')) verdicts.push(...(await follow(context)))
	} finally {
		await server.stop()
		await rm(dir, { recursive: true, force: true })
	}
	for (const v of verdicts) console.log(formatVerdict(v, v.budget === 'memory' ? 'MB' : 'ms'))
	if (verdicts.some((v) => !v.pass)) process.exit(1)
}

main().catch((error: unknown) => {
	console.error(`budgets: ${error instanceof Error ? error.message : String(error)}`)
	process.exit(1)
})
