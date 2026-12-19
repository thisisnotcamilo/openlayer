#!/usr/bin/env bun
/**
 * Lets an agent drive the real openlayer-tui one command at a time. `start` prints a run
 * handle; every other command takes it. See .claude/skills/drive-tui/SKILL.md.
 */
import { randomBytes } from 'node:crypto'
import { access, constants } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import {
	BACKENDS,
	type Backend,
	type Terminal,
	WaitTimeout,
	attachTerminal,
	devstackRun,
	forwardedEnvironment,
	launchTerminal,
	listTerminals,
	shoot,
	waitForScreen,
	waitForStableScreen,
} from './terminal-driver'

const USAGE = `usage: drive.ts <command> ...

  start [--backend tmux|rex] [--cwd DIR] [--size COLSxROWS] [--stack-root DIR]
        [--binary PATH | --no-build] [--id NAME] [-- TUI-ARGS...]
                              build and launch the TUI; prints the run handle
  keys HANDLE SPEC...         send keys: Enter Escape Tab BSpace Up Down Left Right
                              PageUp PageDown Home End, C-x, M-x, S-Enter; anything else is
                              typed as text, so 3j sends a count and a motion. Under tmux,
                              S-Enter arrives as Enter unless tmux has extended-keys on
  type HANDLE TEXT            type TEXT exactly
  paste HANDLE TEXT           paste TEXT as a terminal paste
  screen HANDLE               print the screen
  wait HANDLE PATTERN [--regex] [--timeout MS]
                              wait until the screen shows PATTERN, then print it
  settle HANDLE [--quiet MS] [--timeout MS]
                              wait until the screen holds still for MS (500), then print it
  status HANDLE               print "running" or "exited CODE", and the size
  shot HANDLE [PATH]          photograph the Rex app window showing the run (Rex only;
                              the app switches to the run for about two seconds)
  stop HANDLE                 end the TUI and remove its terminal
  ls                          list live runs`

const repoRoot = resolve(import.meta.dir, '../../..')

class UsageError extends Error {}

/** Takes `--name value` and `--flag` options out of args, leaving the positionals. */
function options(args: string[]) {
	return {
		flag: (name: string) => {
			const index = args.indexOf(name)
			if (index !== -1) args.splice(index, 1)
			return index !== -1
		},
		value: (name: string) => {
			const index = args.indexOf(name)
			if (index === -1) return undefined
			const [, value] = args.splice(index, 2)
			if (value === undefined) throw new UsageError(`${name} needs a value`)
			return value
		},
	}
}

function milliseconds(value: string | undefined, fallback: number): number {
	if (value === undefined) return fallback
	const parsed = Number(value)
	if (!Number.isInteger(parsed) || parsed <= 0) throw new UsageError(`${value} is not a positive number of ms`)
	return parsed
}

async function printScreen(terminal: Terminal, lines: string[]) {
	console.log(lines.join('\n'))
	const status = await terminal.exitStatus()
	if (status !== undefined) console.error(`[the TUI exited with status ${status}]`)
}

async function buildBinary(): Promise<string> {
	const build = Bun.spawn(['cargo', 'build', '-p', 'openlayer-tui'], {
		cwd: repoRoot,
		env: { ...Bun.env, CARGO_BUILD_JOBS: Bun.env.CARGO_BUILD_JOBS ?? '2' },
		stdout: 'ignore',
		stderr: 'pipe',
	})
	const stderr = await new Response(build.stderr).text()
	if ((await build.exited) !== 0) throw new Error(`cargo build -p openlayer-tui failed:\n${stderr}`)
	return join(Bun.env.CARGO_TARGET_DIR ?? join(repoRoot, 'target'), 'debug', 'openlayer-tui')
}

async function start(args: string[]) {
	const dashes = args.indexOf('--')
	const tuiArgs = dashes === -1 ? [] : args.splice(dashes).slice(1)
	const option = options(args)
	const backend = (option.value('--backend') ?? 'tmux') as Backend
	if (!BACKENDS.includes(backend)) throw new UsageError(`--backend must be one of ${BACKENDS.join(', ')}`)
	const cwd = resolve(option.value('--cwd') ?? process.cwd())
	const sizeText = option.value('--size') ?? '160x48'
	const size = /^(\d+)x(\d+)$/u.exec(sizeText)
	if (!size) throw new UsageError(`--size takes COLSxROWS, such as 160x48, not ${sizeText}`)
	const stackRoot = option.value('--stack-root')
	const binaryOption = option.value('--binary')
	const noBuild = option.flag('--no-build')
	const id = option.value('--id') ?? randomBytes(3).toString('hex')
	if (args.length > 0) throw new UsageError(`unexpected ${args.join(' ')}`)

	// A stale binary would test yesterday's code, so start builds unless told which binary to run.
	const binary = resolve(
		binaryOption ??
			(noBuild
				? join(Bun.env.CARGO_TARGET_DIR ?? join(repoRoot, 'target'), 'debug', 'openlayer-tui')
				: await buildBinary()),
	)
	const executable = await access(binary, constants.X_OK).then(
		() => true,
		() => false,
	)
	if (!executable)
		throw new Error(`${binary} is missing or not executable; build it with cargo build -p openlayer-tui`)
	if ((await listTerminals()).includes(`${backend}-${id}`))
		throw new Error(`a run ${backend}-${id} exists; stop it first`)

	const devstack = stackRoot ? await devstackRun(resolve(stackRoot)) : { args: [], environment: {} }
	const terminal = await launchTerminal(backend, {
		id,
		cwd,
		command: [binary, ...devstack.args, ...tuiArgs],
		environment: { ...forwardedEnvironment(Bun.env), ...devstack.environment },
		size: { columns: Number(size[1]), rows: Number(size[2]) },
	})

	// A TUI that cannot start (no login, no task) exits at once; report it instead of a dead handle.
	const lines = await waitForScreen(terminal, (screen) => screen.length > 0, 'the first screen', 10_000).catch(
		(error: unknown) => (error instanceof WaitTimeout ? error.lastScreen : []),
	)
	const status = await terminal.exitStatus()
	if (status !== undefined) {
		console.error(lines.join('\n'))
		await terminal.stop()
		throw new Error(`the TUI exited with status ${status} at start`)
	}
	console.log(terminal.handle)
}

async function main() {
	const [command, ...args] = Bun.argv.slice(2)
	if (command === 'start') return start(args)
	if (command === 'ls') return console.log((await listTerminals()).join('\n'))
	if (command === undefined || command === 'help' || command === '--help') return console.log(USAGE)

	const option = options(args)
	const regex = option.flag('--regex')
	const timeoutMs = milliseconds(option.value('--timeout'), 5_000)
	const quietMs = milliseconds(option.value('--quiet'), 500)
	const [handle, ...rest] = args
	if (!handle) throw new UsageError(`${command} needs a run handle`)
	const terminal = attachTerminal(handle)

	switch (command) {
		case 'keys':
			if (rest.length === 0) throw new UsageError('keys needs at least one key spec')
			for (const spec of rest) await terminal.send(spec)
			return
		case 'type':
		case 'paste': {
			if (rest.length !== 1 || rest[0] === undefined) throw new UsageError(`${command} takes one TEXT argument`)
			return command === 'type' ? terminal.type(rest[0]) : terminal.paste(rest[0])
		}
		case 'screen':
			return printScreen(terminal, await terminal.capture())
		case 'wait': {
			if (rest.length !== 1 || rest[0] === undefined) throw new UsageError('wait takes one PATTERN')
			const pattern = regex ? new RegExp(rest[0], 'u') : rest[0]
			return printScreen(terminal, await waitForScreen(terminal, pattern, JSON.stringify(rest[0]), timeoutMs))
		}
		case 'settle':
			return printScreen(terminal, await waitForStableScreen(terminal, quietMs, timeoutMs))
		case 'status': {
			const [status, size] = await Promise.all([terminal.exitStatus(), terminal.size()])
			return console.log(`${status === undefined ? 'running' : `exited ${status}`} ${size.columns}x${size.rows}`)
		}
		case 'shot': {
			const path = resolve(rest[0] ?? `${handle}-${Date.now()}.png`)
			await shoot(handle, path)
			return console.log(path)
		}
		case 'stop': {
			const status = await terminal.exitStatus().catch(() => undefined)
			await terminal.stop()
			return console.log(status === undefined ? 'stopped' : `stopped; the TUI had exited with status ${status}`)
		}
		default:
			throw new UsageError(`unknown command ${command}`)
	}
}

main().catch((error: unknown) => {
	if (error instanceof WaitTimeout) console.log(error.lastScreen.join('\n'))
	console.error(`drive.ts: ${error instanceof Error ? error.message : String(error)}`)
	if (error instanceof UsageError) console.error(`\n${USAGE}`)
	process.exit(1)
})
