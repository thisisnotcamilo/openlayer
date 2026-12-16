/**
 * Drives the real openlayer-tui binary in a terminal the driver owns: tmux by default, Rex for
 * the direct kitty path and pixel shots. the drive.ts CLI and session-journey.ts run on it.
 */
import { attachRex, launchRex, listRex, shootRex } from './rex'
import { type LaunchOptions, type Terminal, run } from './shared'
import { attachTmux, launchTmux, listTmux } from './tmux'

export { parseCapture, run, type LaunchOptions, type Terminal } from './shared'
export { rexKey } from './rex'
export { tmuxKeyArguments, tmuxServerEnvironment } from './tmux'

export const BACKENDS = ['tmux', 'rex'] as const
export type Backend = (typeof BACKENDS)[number]

export function launchTerminal(backend: Backend, options: LaunchOptions): Promise<Terminal> {
	return backend === 'rex' ? launchRex(options) : launchTmux(options)
}

/** Reads a handle such as `tmux-3f9a1c` back into its backend and id. */
export function parseHandle(handle: string): { backend: Backend; id: string } {
	const match = /^(tmux|rex)-([\w-]+)$/u.exec(handle)
	if (!match?.[1] || !match[2]) throw new Error(`${handle} is not a run handle; drive.ts ls lists them`)
	return { backend: match[1] as Backend, id: match[2] }
}

export function attachTerminal(handle: string): Terminal {
	const { backend, id } = parseHandle(handle)
	return backend === 'rex' ? attachRex(id) : attachTmux(id)
}

export async function listTerminals(): Promise<string[]> {
	const rex = await listRex().catch(() => [])
	return [...(await listTmux()).map((id) => `tmux-${id}`), ...rex.map((id) => `rex-${id}`)]
}

/** Photographs the run in the Rex app window. Only Rex can show kitty images to the camera. */
export function shoot(handle: string, path: string): Promise<void> {
	const { backend, id } = parseHandle(handle)
	if (backend !== 'rex') throw new Error('shot needs a Rex run; start one with --backend rex')
	return shootRex(id, path)
}

export type ScreenPattern = string | RegExp | ((lines: string[]) => boolean)

export function screenMatches(lines: string[], pattern: ScreenPattern): boolean {
	if (typeof pattern === 'function') return pattern(lines)
	const text = lines.join('\n')
	return typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text)
}

/** The status line is the last non-empty row of the screen. */
export function statusLine(lines: string[]): string {
	return lines.findLast((line) => line.trim() !== '') ?? ''
}

export class WaitTimeout extends Error {
	constructor(
		what: string,
		timeoutMs: number,
		readonly lastScreen: string[],
	) {
		super(`timed out after ${timeoutMs} ms waiting for ${what}`)
	}
}

const POLL_MS = 100

/** Polls the screen until it matches, and returns it. A timeout carries the last screen. */
export async function waitForScreen(
	terminal: Terminal,
	pattern: ScreenPattern,
	what: string,
	timeoutMs = 5_000,
): Promise<string[]> {
	const deadline = Date.now() + timeoutMs
	for (;;) {
		const lines = await terminal.capture()
		if (screenMatches(lines, pattern)) return lines
		if (Date.now() > deadline) throw new WaitTimeout(what, timeoutMs, lines)
		await Bun.sleep(POLL_MS)
	}
}

/** Waits until the screen has not changed for quietMs, so a key's redraw has landed. */
export async function waitForStableScreen(terminal: Terminal, quietMs = 300, timeoutMs = 5_000): Promise<string[]> {
	const deadline = Date.now() + timeoutMs
	let lines = await terminal.capture()
	let changedAt = Date.now()
	for (;;) {
		await Bun.sleep(POLL_MS)
		const next = await terminal.capture()
		if (next.join('\n') !== lines.join('\n')) {
			lines = next
			changedAt = Date.now()
		} else if (Date.now() - changedAt >= quietMs) {
			return lines
		}
		if (Date.now() > deadline) throw new WaitTimeout(`the screen to hold still for ${quietMs} ms`, timeoutMs, lines)
	}
}

export async function waitUntil<T>(probe: () => Promise<T | undefined>, what: string, timeoutMs: number): Promise<T> {
	const deadline = Date.now() + timeoutMs
	for (;;) {
		const value = await probe()
		if (value !== undefined) return value
		if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`)
		await Bun.sleep(POLL_MS)
	}
}

/**
 * The caller's variables a run passes to the TUI: the ones it reads (`env.rs`, the
 * `OPENLAYER_TUI_*` settings) and no others. Both backends start the TUI with only these, so a
 * run means the same under tmux and Rex. Bun loads the checkout's `.env` into every script, so
 * a prefix match would hand the TUI its secrets; `DEVSTACK_ID` is left out because it would
 * point a prod run at a devstack's host.
 */
export function forwardedEnvironment(env: Record<string, string | undefined>): Record<string, string> {
	return Object.fromEntries(
		Object.entries(env).filter(
			(entry): entry is [string, string] =>
				entry[1] !== undefined && (entry[0] === 'OPENLAYER_HOME' || entry[0].startsWith('OPENLAYER_TUI_')),
		),
	)
}

/** The id of the devstack running in stackRoot, as `--env devstack:<id>` takes it. */
export async function devstackId(stackRoot: string): Promise<string> {
	const status = JSON.parse(
		await run(['bun', '--bun', 'run', 'devstack', 'status', '--json'], { cwd: stackRoot }),
	) as {
		id: string
	}
	return status.id
}

/**
 * How a run reaches the devstack in stackRoot: the TUI arguments that pick it, and
 * `DEVSTACK_ID`, which makes the TUI read that stack's `host_id_<id>` for launches.
 */
export async function devstackRun(stackRoot: string): Promise<{ args: string[]; environment: Record<string, string> }> {
	const id = await devstackId(stackRoot)
	return { args: ['--env', `devstack:${id}`], environment: { DEVSTACK_ID: id } }
}
