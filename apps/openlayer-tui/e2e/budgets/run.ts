#!/usr/bin/env bun
/**
 * The budget checks of ADR 0005, measured as ADR 0018 says. Each runs the shipped release
 * binary on a pseudo-terminal with `--server` at the local replay server (ADR 0014), reads its
 * timing log, prints the number and its budget, and exits non-zero when any budget is exceeded.
 * The pseudo-terminal answers as kitty does (`kitty-terminal.ts`), so every run has graphics
 * and its render worker, as a user in Rex or kitty has.
 *
 * Usage: bun apps/openlayer-tui/e2e/budgets/run.ts [--binary PATH] [cold-start]
 *        [session-readable] [follow] [review] [binary]
 * `follow` is one run that yields key to frame, live update to frame, and, after a review of the
 * corpus beside the session, memory. `review` yields the slice B times. With no budget named,
 * all run. `check:tui-budgets` builds the binary first.
 */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { type Fixture, buildFixture } from './fixture'
import { type GraphicsStats, KittyTerminal } from './kitty-terminal'
import { type ReplayServer, startReplayServer } from './replay-server'
import { Screen } from './screen'
import { type TimingKind, type Verdict, formatVerdict, parseTimingLog, percentile, verdict } from './stats'

const BUDGET_MS = {
	coldStart: 150,
	keyToFrame: 16,
	keyToFrameMax: 33,
	liveToFrame: 100,
	sessionReadable: 500,
	openArtifact: 500,
	scrollFrame: 8,
	firstMermaidRaster: 100,
	firstMockupRaster: 300,
	cachedRaster: 16,
	resentPage: 150,
}
const BUDGET_MEMORY_MB = 400
const BUDGET_BINARY_MB = 60
/**
 * The document gets 78 columns and 44 rows of this screen, beside the conversation, its margin,
 * and the titles: the size the raster budgets were set at. A shorter one wants two slices of a
 * page with a static-preview note, not the three `OPENED_PAGE_SLICES` waits for.
 */
const COLUMNS = 168
const ROWS = 49
/** One stream delta every 50 ms: a steady agent's token rate, and 20 live frames a second. */
const LIVE_INTERVAL_MS = 50
const COLD_START = { warmup: 2, samples: 20 }
const SESSION_READABLE = { warmup: 1, samples: 10 }
const KEYS = { warmup: 20, samples: 200, gapMs: 25 }
const LIVE_SECONDS = 10
/**
 * A reader looks at a list before choosing from it. The pause matters: Enter on the session list
 * the moment it drew measured the open at 20 ms, and after this pause at about 50 ms, which is
 * what a user gets. It also lets the worker the task screen started warm up.
 */
const READ_PAUSE_MS = 1_000
/**
 * Each review run is a fresh process that pauses on the artifact list like a reader. The
 * document's open asks for its first diagram and `G` for its last; each `gg` and `G` after that
 * brings back one the terminal still holds, as does each reopen of a mockup. The mockups' slices
 * then push both diagrams out of the terminal, so the document opened again sends them again.
 * The screenshots, each opened once, finish pushing out the mockups, so each mockup's last
 * return sends its slices again (ADR 0020).
 */
const REVIEW = { warmup: 2, runs: 10, scrollKeys: 10, scrollCycles: 3, returns: 3, reopens: 2 }
/** A raster budget gates p95 of at least this many warm samples (ADR 0018). */
const RASTER_SAMPLES = 20
/**
 * The slices a mockup opened at its top wants: the one on screen and the two within the screens
 * after it. All must be sent again: slices last wanted together leave the terminal in any order,
 * so fewer can mean it still held the one on screen.
 */
const OPENED_PAGE_SLICES = 3
const CTRL_F = '\u0006'

const repoRoot = resolve(import.meta.dir, '../../../..')

/** Polls `probe` until it returns a value. `what` is read at the timeout, so it can show the screen then. */
async function until<T>(
	what: string | (() => string),
	timeoutMs: number,
	probe: () => Promise<T | undefined>,
): Promise<T> {
	const deadline = performance.now() + timeoutMs
	while (performance.now() < deadline) {
		const value = await probe()
		if (value !== undefined) return value
		await Bun.sleep(10)
	}
	throw new Error(`timed out after ${timeoutMs} ms waiting for ${typeof what === 'string' ? what : what()}`)
}

type Context = { binary: string; server: ReplayServer; fixture: Fixture; dir: string }

let runs = 0

/**
 * One fresh TUI process on its own pseudo-terminal, with its own timing log and a saved session
 * for the replay server. Its output is drained as it comes, so a frame never waits on the reader.
 */
async function launch(context: Context, args: string[]) {
	const name = `run-${++runs}`
	const home = join(context.dir, name)
	const log = join(context.dir, `${name}.timing.jsonl`)
	// The native app's server id of the base URL names the TUI's session file for it.
	const serverId = createHash('sha256').update(context.server.origin).digest('hex').slice(0, 16)
	await Bun.write(join(home, `tui-session-server-${serverId}.json`), JSON.stringify({ session: 'budget-session' }))
	await writeFile(log, '')
	const decoder = new TextDecoder()
	let tty: { write(data: string): unknown } | undefined
	const kitty = new KittyTerminal((reply) => tty?.write(reply))
	const screen = new Screen(COLUMNS, ROWS, (control) => kitty.control(control))
	let waiters: { text: string; found: (at: number) => void }[] = []
	const spawnedAt = performance.now()
	const child = Bun.spawn([context.binary, '--server', context.server.origin, ...args], {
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
			data(terminal, data: Uint8Array) {
				const at = performance.now()
				tty = terminal
				screen.feed(decoder.decode(data, { stream: true }))
				if (waiters.length === 0) return
				const shown = screen.text()
				for (const waiter of waiters) if (shown.includes(waiter.text)) waiter.found(at)
				waiters = waiters.filter((waiter) => !shown.includes(waiter.text))
			},
		},
	})
	const lines = async () => parseTimingLog(await readFile(log, 'utf8'))
	const samples = async (kind: TimingKind) =>
		(await lines()).filter((line) => line.kind === kind).map((line) => line.ms ?? Number.NaN)
	return {
		samples,
		/** Waits until the log holds more than `count` samples of `kind`, then returns them. */
		more: (kind: TimingKind, count: number, timeoutMs = 15_000) =>
			until(
				() => `sample ${count + 1} of ${kind} in ${log}:\n${screen.text()}`,
				timeoutMs,
				async () => {
					const all = await samples(kind)
					return all.length > count ? all : undefined
				},
			),
		/** The peak RSS of each process, once both logged it at exit; the worker's is the
		 *  largest of its generations, which never overlap. */
		peaks: () =>
			until(`both processes' peak RSS in ${log}`, 10_000, async () => {
				const all = await lines()
				const peak = (kind: TimingKind) =>
					Math.max(...all.filter((line) => line.kind === kind).map((line) => line.mb ?? Number.NaN))
				const tui = peak('peak_rss_tui')
				const worker = peak('peak_rss_worker')
				return Number.isFinite(tui) && Number.isFinite(worker) ? { tui, worker } : undefined
			}),
		graphics: () => kitty.verify(),
		uploads: () => kitty.uploads,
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
		/** Types `keys` one at a time, `gapMs` apart, as a reader holding a key. */
		press: async (keys: string[], gapMs: number) => {
			for (const key of keys) {
				child.terminal?.write(key)
				await Bun.sleep(gapMs)
			}
		},
		exited: async () => {
			await child.exited
			child.terminal?.close()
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
		await Bun.sleep(READ_PAUSE_MS)
		if (which === 'oneTurn') run.type('j')
		run.type('\r')
		const ms = await run.first('session_readable')
		await run.kill()
		if (i >= SESSION_READABLE.warmup) samples.push(ms)
	}
	return verdict(
		`session readable, ${which === 'large' ? 'p90 session' : 'one-turn session'}`,
		`Enter on the session list, after a ${READ_PAUSE_MS} ms look at it, to the first frame with the loaded tail of a 1,500-event, 4.1 MB session${which === 'oneTurn' ? ' that is one turn' : ''}, in a fresh process`,
		samples,
		[{ label: 'max', budget: BUDGET_MS.sessionReadable }],
	)
}

/**
 * One process: open the large session, let live text stream, move through the transcript, keep
 * streaming, then review the corpus beside it with every image open, and quit. Both processes
 * log their peak RSS as they end.
 */
async function follow(context: Context): Promise<Verdict[]> {
	const run = await launch(context, [context.fixture.budgetTask])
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

	const reviewed = await reviewEverything(context, run)
	run.type(':q!\r')
	await run.exited()
	const peaks = await run.peaks()
	const graphics = run.graphics()

	if (keySamples.length < KEYS.samples) {
		throw new Error(`only ${keySamples.length} of ${KEYS.samples} keys drew a frame; the check measured nothing`)
	}
	if (liveSamples.length < 100) {
		throw new Error(`only ${liveSamples.length} live frames for ${deltas} stream deltas; live text did not draw`)
	}
	requireRasters(graphics, reviewed.rasters, 'the memory review')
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
			`peak RSS of the TUI (${peaks.tui.toFixed(1)} MB) plus its render worker (${peaks.worker.toFixed(1)} MB), from getrusage in each, over one process that followed the large session, then paged through ${reviewed.summary} beside it (${graphics.verified} rasters uploaded and verified)`,
			[peaks.tui + peaks.worker],
			[{ label: 'max', budget: BUDGET_MEMORY_MB }],
		),
	]
}

/**
 * From a session screen: the artifact list, the document paged through its embeds to the end,
 * then each mockup paged through and each screenshot opened. Returns the rasters that must
 * have been uploaded, and what was reviewed.
 */
async function reviewEverything(context: Context, run: Run) {
	const { review } = context.fixture
	run.type('a')
	await run.waitFor(review.document)
	let opens = (await run.samples('open_artifact')).length
	// Slow enough that each screen's embeds render before the next, as a reader pages.
	const open = async (down: number) => {
		run.type('\r')
		await run.more('open_artifact', opens++)
		await Bun.sleep(300)
		await run.press(Array<string>(down).fill(CTRL_F), 150)
		await Bun.sleep(300)
	}
	await open(45)
	run.type('G')
	await Bun.sleep(500)
	run.type('q')
	for (const _ of [...review.mockups, ...review.screenshots]) {
		run.type('j')
		await open(8)
		run.type('q')
	}
	const pictures = review.mockups.length + review.screenshots.length
	// Each picture shows embedded in the document and again opened on its own.
	return { rasters: review.diagrams + 2 * pictures, summary: `the ${1 + pictures} corpus artifacts` }
}

type Run = Awaited<ReturnType<typeof launch>>

/** A review that uploaded fewer verified rasters than `expected`, or any bad one, measured nothing. */
function requireRasters(graphics: GraphicsStats, expected: number, what: string) {
	if (graphics.failures.length > 0) throw new Error(`${what}: bad uploads: ${graphics.failures.join('; ')}`)
	if (graphics.verified < expected) {
		throw new Error(
			`${what}: ${graphics.verified} rasters uploaded, expected at least ${expected}; rendering did not happen`,
		)
	}
}

/**
 * Fresh processes, each a reader's first look at the corpus: open the document (its first
 * diagram), move through its first screens, jump to its end (its last diagram) and back, open
 * each mockup (its first slice) and open it again, return to the document's two diagrams, then
 * open each screenshot and return to each mockup.
 */
async function review(context: Context): Promise<Verdict[]> {
	const { review } = context.fixture
	const kept: Record<
		'opens' | 'onOpen' | 'onJump' | 'mockup' | 'held' | 'resent' | 'resentPage' | 'scroll',
		number[]
	> = {
		opens: [],
		onOpen: [],
		onJump: [],
		mockup: [],
		held: [],
		resent: [],
		resentPage: [],
		scroll: [],
	}
	const documentBytes = review.bodies.get(review.artifacts[0]?.id ?? '')?.length ?? 0
	let uploads = 0
	for (let i = 0; i < REVIEW.warmup + REVIEW.runs; i++) {
		const served = context.server.bodyBytesServed()
		const run = await launch(context, [context.fixture.budgetTask])
		await run.waitFor('One-turn session')
		run.type('a')
		await run.waitFor(review.document)
		await Bun.sleep(READ_PAUSE_MS)
		const count = async (kind: TimingKind) => (await run.samples(kind)).length
		const expect = async (kind: TimingKind) => run.more(kind, await count(kind))

		const opened = expect('open_artifact')
		const firstDiagram = expect('first_mermaid_raster')
		run.type('\r')
		await opened
		await firstDiagram
		for (let cycle = 0; cycle < REVIEW.scrollCycles; cycle++) {
			await run.press(Array<string>(REVIEW.scrollKeys).fill('j'), KEYS.gapMs)
			await run.press(Array<string>(REVIEW.scrollKeys).fill('k'), KEYS.gapMs)
		}
		const lastDiagram = expect('first_mermaid_raster')
		run.type('G')
		await lastDiagram
		/** Presses `key` to bring back rasters shown before, and returns the uploads that took. */
		const returns = async (key: string) => {
			const uploaded = run.uploads()
			const returned = expect('cached_raster')
			run.type(key)
			await returned
			await Bun.sleep(200)
			return run.uploads() - uploaded
		}
		const held = async (key: string) => {
			if ((await returns(key)) > 0) throw new Error(`${key} sent a raster the terminal should still hold`)
		}
		// Both ends of the document are drawn and sent before the first return.
		await Bun.sleep(200)
		for (let back = 0; back < REVIEW.returns; back++) for (const key of ['gg', 'G']) await held(key)
		run.type('q')
		for (const _ of review.mockups) {
			const page = expect('first_mockup_raster')
			const pageOpened = expect('open_artifact')
			run.type('j')
			run.type('\r')
			await pageOpened
			await page
			await run.press([CTRL_F, CTRL_F, CTRL_F], 200)
			for (let again = 0; again < REVIEW.reopens; again++) {
				run.type('gg')
				run.type('q')
				await Bun.sleep(200)
				await held('\r')
			}
			run.type('q')
		}
		const heldReturns = await count('cached_raster')
		run.type('gg')
		await Bun.sleep(200)
		for (const key of ['\r', 'G']) {
			if ((await returns(key)) === 0) {
				throw new Error(
					`review run ${i + 1}: the terminal still held the document's diagrams; nothing was sent again`,
				)
			}
		}
		run.type('q')
		/** Waits until `slices` more rasters than `before` were sent. */
		const sent = (what: string, before: number, slices: number) =>
			until(
				() => `${what} to be sent in review run ${i + 1}: ${run.uploads() - before} of ${slices} slices were`,
				5_000,
				async () => run.uploads() - before >= slices || undefined,
			)
		run.type('j'.repeat(review.mockups.length))
		for (const screenshot of review.screenshots) {
			const before = run.uploads()
			run.type('j')
			run.type('\r')
			await sent(screenshot, before, 1)
			run.type('q')
		}
		run.type('gg')
		const diagramReturns = await count('cached_raster')
		for (const mockup of review.mockups) {
			const before = run.uploads()
			run.type('j')
			await returns('\r')
			await sent(`${mockup} again`, before, OPENED_PAGE_SLICES)
			run.type('q')
		}
		run.type(':q!\r')
		await run.exited()
		const graphics = run.graphics()
		requireRasters(graphics, 4, `review run ${i + 1}`)
		if (context.server.bodyBytesServed() - served < documentBytes) {
			throw new Error(`review run ${i + 1} never read the document's body from storage`)
		}
		uploads += graphics.verified
		if (i < REVIEW.warmup) continue
		// The document's open; a mockup's opens draw a box from a body its embed already loaded.
		kept.opens.push(...(await run.samples('open_artifact')).slice(0, 1))
		const diagrams = await run.samples('first_mermaid_raster')
		if (diagrams.length !== 2)
			throw new Error(`review run ${i + 1} timed ${diagrams.length} first diagrams, not the 2 it asked for`)
		const [onOpen = Number.NaN, onJump = Number.NaN] = diagrams
		kept.onOpen.push(onOpen)
		kept.onJump.push(onJump)
		kept.mockup.push(...(await run.samples('first_mockup_raster')))
		const cached = await run.samples('cached_raster')
		kept.held.push(...cached.slice(0, heldReturns))
		kept.resent.push(...cached.slice(heldReturns, diagramReturns))
		kept.resentPage.push(...cached.slice(diagramReturns))
		kept.scroll.push(...(await run.samples('scroll_frame')))
	}
	for (const [what, samples] of [
		['first Mermaid raster', [...kept.onOpen, ...kept.onJump]],
		['first mockup raster', kept.mockup],
		['cached raster the terminal held', kept.held],
		['cached raster sent again', kept.resent],
		['page slice sent again', kept.resentPage],
	] as const) {
		if (samples.length < RASTER_SAMPLES) {
			throw new Error(
				`only ${samples.length} ${what} samples, fewer than ${RASTER_SAMPLES}; the check measured too little`,
			)
		}
	}
	const runs = `${REVIEW.runs} fresh processes after ${REVIEW.warmup} discarded, ${uploads} rasters uploaded and verified in all`
	const p95 = (budget: number) => [{ label: 'p95', budget }]
	return [
		verdict(
			'open artifact',
			`Enter on the artifact list to the first frame with the document's layout and text, rasters excluded: the ${(documentBytes / 1e6).toFixed(2)} MB document read from storage, checked, parsed, and laid out; ${runs}`,
			kept.opens,
			[{ label: 'max', budget: BUDGET_MS.openArtifact }],
		),
		verdict(
			'scroll frame',
			`one j or k read in the document to its frame written, ${KEYS.gapMs} ms apart, when every raster on screen was resident; ${runs}`,
			kept.scroll,
			[{ label: 'p99', budget: BUDGET_MS.scrollFrame }],
		),
		verdict(
			'first Mermaid raster',
			`the demand that first asks the warm worker for a diagram on screen to the frame that places it: the document's first, a flowchart asked as it opens (median ${median(kept.onOpen)} ms), and its last, a timeline asked on G after the reader paused (median ${median(kept.onJump)} ms); ${runs}`,
			[...kept.onOpen, ...kept.onJump],
			p95(BUDGET_MS.firstMermaidRaster),
		),
		verdict(
			'first mockup raster',
			`the demand that first asks the warm worker for a mockup on screen to the frame that places its first slice (measure, slice render, compression, pipe, upload); ${runs}`,
			kept.mockup,
			p95(BUDGET_MS.firstMockupRaster),
		),
		verdict(
			'cached raster, still held',
			`a key that brings back a raster shown lately, to the frame that places it with nothing sent: k, gg, or G onto a diagram, and Enter on a mockup opened before; ${runs}`,
			kept.held,
			p95(BUDGET_MS.cachedRaster),
		),
		verdict(
			'cached raster, sent again',
			`a key that brings back one of the document's diagrams after the mockups pushed it out of the terminal, to the frame that places it, uploaded from the compressed cache; ${runs}`,
			kept.resent,
			p95(BUDGET_MS.cachedRaster),
		),
		verdict(
			'page slice, sent again',
			`Enter on a mockup after other rasters pushed it out of the terminal, to the frame that places its first slice, uploaded from the compressed cache; the terminal's own decode is not in it; ${runs}`,
			kept.resentPage,
			p95(BUDGET_MS.resentPage),
		),
	]
}

const median = (samples: number[]) => (samples.length > 0 ? percentile(samples, 50).toFixed(1) : 'none')

/** The shipped binary, release-built and stripped by the workspace profile. */
async function binarySize(context: Context): Promise<Verdict> {
	const mb = (await stat(context.binary)).size / 1024 / 1024
	return verdict(
		'binary size',
		`the stripped release binary, render stack linked, on ${process.platform} ${process.arch}`,
		[mb],
		[{ label: 'max', budget: BUDGET_BINARY_MB }],
	)
}

const CHECKS = ['cold-start', 'session-readable', 'follow', 'review', 'binary'] as const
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
		if (checks.has('review')) verdicts.push(...(await review(context)))
		if (checks.has('binary')) verdicts.push(await binarySize(context))
		if (server.misses().length > 0) {
			throw new Error(`the replay server could not answer ${server.misses().join(', ')}; a run measured an error`)
		}
	} finally {
		await server.stop()
		await rm(dir, { recursive: true, force: true })
	}
	for (const v of verdicts) console.log(formatVerdict(v, ['memory', 'binary size'].includes(v.budget) ? 'MB' : 'ms'))
	if (verdicts.some((v) => !v.pass)) process.exit(1)
}

main().catch((error: unknown) => {
	console.error(`budgets: ${error instanceof Error ? error.message : String(error)}`)
	process.exit(1)
})
