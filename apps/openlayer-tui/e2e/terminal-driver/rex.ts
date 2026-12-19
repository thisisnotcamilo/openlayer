/**
 * The Rex backend: one Rex session per run, kept out of the app's view so no client owns
 * its block and the requested size holds. The TUI talks to Rex directly here, so kitty
 * graphics take the path real users get, and `shot` can photograph them.
 */
import { type LaunchOptions, type Size, type Terminal, parseCapture, parseKeySpec, run } from './shared'

const LABEL_PREFIX = 'tui-drive-'

const REX_KEY_NAMES = {
	Enter: 'enter',
	Escape: 'escape',
	Tab: 'tab',
	BSpace: 'backspace',
	Up: 'up',
	Down: 'down',
	Left: 'left',
	Right: 'right',
	PageUp: 'page_up',
	PageDown: 'page_down',
	Home: 'home',
	End: 'end',
} as const

/** Turns a key spec into a `rex send-key` key, or undefined for literal text. */
export function rexKey(spec: string): string | undefined {
	const key = parseKeySpec(spec)
	if (key.kind === 'key') return REX_KEY_NAMES[key.name]
	if (key.kind === 'shift-enter') return 'shift+enter'
	if (key.kind === 'chord') return `${key.modifier}+${key.key}`
	return undefined
}

export async function launchRex(options: LaunchOptions): Promise<Terminal> {
	const label = `${LABEL_PREFIX}${options.id}`
	await run([
		'rex',
		'new',
		label,
		'--keep-open',
		'--shell',
		'none',
		'--cwd',
		options.cwd,
		'--',
		'/usr/bin/env',
		...Object.entries(options.environment).map(([key, value]) => `${key}=${value}`),
		...options.command,
	])
	const terminal = attachRex(options.id)
	await blockMethod(label, await blockOf(label), 'resize', options.size)
	return terminal
}

async function blockOf(label: string): Promise<string> {
	const block = (await run(['rex', 'block', 'ls', '-s', label, '-q', '--short=false'])).trim().split('\n')[0]
	if (!block) throw new Error(`the Rex session ${label} has no block`)
	return block
}

/** Calls a terminal block method; only resize takes arguments here. */
async function blockMethod(label: string, block: string, method: string, args?: Size): Promise<unknown> {
	const output = await run([
		'rex',
		'api',
		'call',
		'-s',
		label,
		'block.method',
		JSON.stringify({ block_id: block, method, args: args ?? {} }),
	])
	return JSON.parse(output)
}

export function attachRex(id: string): Terminal {
	const label = `${LABEL_PREFIX}${id}`
	let block: Promise<string> | undefined
	const target = async () => ['-s', label, '-b', await (block ??= blockOf(label))]
	const size = async () => (await blockMethod(label, await (block ??= blockOf(label)), 'size')) as Size
	return {
		handle: `rex-${id}`,
		send: async (spec) => {
			const key = rexKey(spec)
			await run(key ? ['rex', 'send-key', ...(await target()), key] : ['rex', 'send', ...(await target()), spec])
		},
		type: async (text) => {
			await run(['rex', 'send', ...(await target()), text])
		},
		paste: async (text) => {
			const event = { block_id: await (block ??= blockOf(label)), event: { type: 'paste', payload: { text } } }
			await run(['rex', 'api', 'call', '-s', label, 'block.event', JSON.stringify(event)])
		},
		capture: async () => {
			// The capture holds scrollback above the screen; the screen is its last rows.
			const { rows } = await size()
			const lines = (await run(['rex', 'capture', ...(await target())])).replace(/\n$/u, '').split('\n')
			return parseCapture(lines.slice(-rows).join('\n'))
		},
		size: async () => {
			const { columns, rows } = await size()
			return { columns, rows }
		},
		exitStatus: async () => {
			const process = (await blockMethod(label, await (block ??= blockOf(label)), 'process')) as {
				last_exit: { exit_code: number } | null
			}
			return process.last_exit?.exit_code
		},
		stop: async () => {
			await run(['rex', 'kill', label], { allowFailure: true })
		},
	}
}

/** The ids of Rex runs that still exist. */
export async function listRex(): Promise<string[]> {
	const { sessions } = JSON.parse(await run(['rex', 'ls', '--json'])) as { sessions: { label?: string }[] }
	return sessions.flatMap(({ label }) => (label?.startsWith(LABEL_PREFIX) ? [label.slice(LABEL_PREFIX.length)] : []))
}

type RexWindow = { number: number; title: string }

/**
 * The session the app window shows. Rex lists the sessions its app is attached to, not the one
 * on screen; only the window's title, "<tab title> - <session label>", names it.
 */
export function shownSession<S extends { label?: string }>(title: string, sessions: S[]): S | undefined {
	return sessions
		.filter(({ label }) => label && (title === label || title.endsWith(` - ${label}`)))
		.sort((a, b) => (b.label?.length ?? 0) - (a.label?.length ?? 0))[0]
}

/** The Rex app's front window, unless macOS has it hidden. */
async function rexWindow(): Promise<RexWindow> {
	const found = await run([
		'osascript',
		'-l',
		'JavaScript',
		'-e',
		`ObjC.import("CoreGraphics");
		const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
		const w = list.find((w) => w.kCGWindowOwnerName === "Rex" && w.kCGWindowLayer === 0);
		w ? JSON.stringify({ number: w.kCGWindowNumber, title: w.kCGWindowName ?? "" }) : "";`,
	])
	if (!found.trim()) throw new Error('the Rex window is not on screen; macOS cannot photograph a hidden window')
	return JSON.parse(found) as RexWindow
}

/**
 * Photographs the Rex app window while it shows the run, then puts back what the app showed.
 * The app owns the block while it shows it, so the TUI is resized to the window and back.
 */
export async function shootRex(id: string, path: string): Promise<void> {
	const label = `${LABEL_PREFIX}${id}`
	const { clients } = JSON.parse(await run(['rex', 'client', 'ls', '--json'])) as {
		clients: {
			info?: { kind?: string; label?: string }
			principal?: { transport?: string }
		}[]
	}
	const app = clients.find(({ info, principal }) => info?.kind === 'app' && principal?.transport === 'unix')
	const client = app?.info?.label
	if (!app || !client) throw new Error('shot needs the Rex app open on this Mac')
	const activeWindow = async (session: string) =>
		JSON.parse(await run(['rex', '-s', session, 'window', 'ls', '--json'])) as {
			session_id: string
			active_window_id: string
		}
	const { number: windowNumber, title } = await rexWindow()
	const { sessions } = JSON.parse(await run(['rex', 'ls', '--json'])) as {
		sessions: { session_id: string; label?: string }[]
	}
	const shown = shownSession(title, sessions)
	if (!shown)
		throw new Error(`cannot tell which session the Rex window "${title}" shows, so it could not be put back`)
	const previous = await activeWindow(shown.session_id)
	const runWindow = await activeWindow(label)
	const terminal = attachRex(id)
	const requested = await terminal.size()
	const select = (session: string, window: string) =>
		run(['rex', '-C', client, 'do', 'session.select', `session_id=${session}`, `window_id=${window}`])

	await select(runWindow.session_id, runWindow.active_window_id)
	try {
		// The TUI redraws for the window's size and uploads its images again.
		await Bun.sleep(2_000)
		await run(['screencapture', '-x', '-o', `-l${windowNumber}`, path])
	} finally {
		await select(previous.session_id, previous.active_window_id).catch(() => undefined)
		await blockMethod(label, await blockOf(label), 'resize', requested).catch(() => undefined)
	}
}
