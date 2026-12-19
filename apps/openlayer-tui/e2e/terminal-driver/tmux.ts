/**
 * The tmux backend: one private tmux server per run, so runs never share state with the
 * user's tmux or with each other. Kitty graphics go through tmux passthrough here, so this
 * backend tests the TUI's tmux path, not the direct one Rex gives.
 */
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { type LaunchOptions, type Terminal, parseCapture, parseKeySpec, run } from './shared'

const SOCKET_PREFIX = 'tui-drive-'
const SESSION = 'tui'

/** Turns a key spec into tmux send-keys arguments. */
export function tmuxKeyArguments(spec: string): string[] {
	const key = parseKeySpec(spec)
	if (key.kind === 'key') return [key.name]
	if (key.kind === 'shift-enter') return ['S-Enter']
	if (key.kind === 'chord') return [`${key.modifier === 'ctrl' ? 'C' : 'M'}-${key.key}`]
	return ['-l', key.text]
}

const socketDirectory = () => join(Bun.env.TMUX_TMPDIR ?? '/tmp', `tmux-${process.getuid?.() ?? ''}`)

/**
 * The caller's variables a tmux server keeps; a Rex pane gets the same kind from the Rex app.
 * The server copies the environment it starts in into every pane, so it starts from this alone
 * and the TUI sees nothing the run did not pass, as under Rex.
 */
export function tmuxServerEnvironment(env: Record<string, string | undefined>): string[] {
	return SERVER_VARIABLES.flatMap((key) => (env[key] === undefined ? [] : [`${key}=${env[key]}`]))
}

const SERVER_VARIABLES = ['HOME', 'PATH', 'USER', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TMUX_TMPDIR', 'COLORTERM']

export async function launchTmux(options: LaunchOptions): Promise<Terminal> {
	const terminal = attachTmux(options.id)
	// remain-on-exit is set before the pane exists, so a TUI that exits at once still leaves its screen and status.
	await run([
		'/usr/bin/env',
		'-i',
		...tmuxServerEnvironment(Bun.env),
		Bun.which('tmux') ?? 'tmux',
		'-L',
		`${SOCKET_PREFIX}${options.id}`,
		'-f',
		'/dev/null',
		'start-server',
		';',
		'set-option',
		'-g',
		'remain-on-exit',
		'on',
		';',
		'new-session',
		'-d',
		'-s',
		SESSION,
		'-x',
		String(options.size.columns),
		'-y',
		String(options.size.rows),
		'-c',
		options.cwd,
		...Object.entries(options.environment).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
		'--',
		...options.command,
	])
	return terminal
}

export function attachTmux(id: string): Terminal {
	const socket = `${SOCKET_PREFIX}${id}`
	const tmux = (...args: string[]) => run(['tmux', '-L', socket, ...args])
	const display = async (format: string) => (await tmux('display-message', '-p', '-t', SESSION, format)).trim()
	return {
		handle: `tmux-${id}`,
		send: async (spec) => {
			await tmux('send-keys', '-t', SESSION, ...tmuxKeyArguments(spec))
		},
		type: async (text) => {
			await tmux('send-keys', '-t', SESSION, '-l', text)
		},
		paste: async (text) => {
			await run(['tmux', '-L', socket, 'load-buffer', '-b', 'drive', '-'], { stdin: text })
			await tmux('paste-buffer', '-p', '-d', '-b', 'drive', '-t', SESSION)
		},
		capture: async () => {
			// tmux's "Pane is dead" line pushes the TUI's last words, such as its error, into
			// the history, so a dead pane is captured whole.
			if ((await display('#{pane_dead}')) !== '1')
				return parseCapture(await tmux('capture-pane', '-p', '-t', SESSION))
			return parseCapture(await tmux('capture-pane', '-p', '-S', '-', '-t', SESSION)).filter(
				(line) => line !== '',
			)
		},
		size: async () => {
			const [columns, rows] = (await display('#{pane_width} #{pane_height}')).split(' ').map(Number)
			return { columns: columns ?? 0, rows: rows ?? 0 }
		},
		exitStatus: async () => {
			const [dead, status] = (await display('#{pane_dead} #{pane_dead_status}')).split(' ')
			return dead === '1' ? Number(status) : undefined
		},
		stop: async () => {
			await tmux('kill-server').catch(() => undefined)
			// tmux leaves the socket file behind, and listTmux would show the run again.
			await rm(join(socketDirectory(), socket), { force: true })
		},
	}
}

/** The ids of tmux runs whose server still answers. */
export async function listTmux(): Promise<string[]> {
	const sockets = (await readdir(socketDirectory()).catch(() => [])).filter((name) => name.startsWith(SOCKET_PREFIX))
	return sockets
		.filter(
			(socket) =>
				Bun.spawnSync(['tmux', '-L', socket, 'has-session', '-t', SESSION], {
					stdout: 'ignore',
					stderr: 'ignore',
				}).exitCode === 0,
		)
		.map((socket) => socket.slice(SOCKET_PREFIX.length))
}
