/**
 * What the devstack journeys share: the stack's status, its database, the browser and the CLI
 * scoped to it as the test-it-locally skill says, and signing the CLI and the TUI in as the
 * shared test user from the root `.env`.
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { type Terminal, run, waitForScreen, waitUntil } from './terminal-driver'

export const repoRoot = resolve(import.meta.dir, '../../..')

export function step(message: string) {
	console.log(`- ${message}`)
}

export function check(ok: boolean, what: string): asserts ok {
	if (!ok) throw new Error(`check failed: ${what}`)
	console.log(`  ok: ${what}`)
}

/**
 * Whether a transcript row starts an unconfirmed message. The cursor bar and the line number come
 * before its mark, and `:set nonu nornu` takes the number away.
 */
export const startsPendingRow = (line: string) => /^[▌ ][ \d]* › /u.test(line)

export const literal = (value: string) => `'${value.replaceAll("'", "''")}'`

/** Reads `--stack-root DIR` from the arguments; the default is this checkout. */
export function stackRootOf(args: string[]): string {
	const flag = args.indexOf('--stack-root')
	if (flag !== -1 && args[flag + 1] === undefined) throw new Error('--stack-root needs a directory')
	return resolve(flag === -1 ? repoRoot : (args[flag + 1] ?? ''))
}

interface Status {
	id: string
	routes: { ui: string; auth: string; api: string; sync: string }
}

export async function openDevstack(stackRoot: string) {
	const status = JSON.parse(
		await run(['bun', '--bun', 'run', 'devstack', 'status', '--json'], { cwd: stackRoot }),
	) as Status
	const email = Bun.env.DEVSTACK_LOCAL_USER_EMAIL
	const password = Bun.env.DEVSTACK_LOCAL_USER_PASSWORD
	if (!email || !password) throw new Error('DEVSTACK_LOCAL_USER_EMAIL and _PASSWORD must be in the root .env')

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

	async function sessionStatus(session: string): Promise<string | undefined> {
		return (await query<{ status: string }>(`select status from sessions where id = ${literal(session)}`))[0]
			?.status
	}

	function untilStatus(session: string, wanted: string, what: string, timeoutMs: number) {
		return waitUntil(async () => ((await sessionStatus(session)) === wanted ? true : undefined), what, timeoutMs)
	}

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
		// A control half behind the composer takes no click at its center.
		await browser('scrollintoview', `@${ref}`)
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

	/** The test user's online daemon, which runs the seeded sessions. */
	async function onlineHost(): Promise<string> {
		const host = await query<{ host_id: string }>(
			`select h.host_id from online_hosts h join users u on u.id = h.user_id where u.email = ${literal(email ?? '')} and h.status = 'online'`,
		)
		if (!host[0]) throw new Error("the test user's daemon is not online; start the stack with its credential")
		return host[0].host_id
	}

	const tuiSessionFile = join(Bun.env.HOME ?? '', '.openlayer', 'openlayer', `tui-session-devstack-${status.id}.json`)

	/** Signs the TUI in with a device code when it has no session file for this stack yet. */
	async function tuiSignIn(tui: Terminal) {
		if (existsSync(tuiSessionFile)) return
		step('TUI: sign in with a device code')
		await waitForScreen(tui, 'Press Enter to sign in', 'the sign-in panel', 15_000)
		await tui.send('Enter')
		const panel = await waitForScreen(tui, /user_code=[A-Z]{4}-[A-Z]{4}/u, 'the device link', 15_000)
		const link = panel.find((line) => line.includes('user_code='))
		check(/https:\/\/auth\.\S+user_code=[A-Z]{4}-[A-Z]{4} /u.test(`${link} `), 'the device link is on one line')
		const code = /user_code=([A-Z]{4}-[A-Z]{4})/u.exec(panel.join('\n'))?.[1] ?? ''
		await approveDevice(code)
		await waitUntil(async () => existsSync(tuiSessionFile) || undefined, 'the TUI session file', 15_000)
		const mode = (await Bun.file(tuiSessionFile).stat()).mode & 0o777
		check(mode === 0o600, `${tuiSessionFile} is written with mode 0600`)
		const credentials = await query(
			`select 1 from credentials where kind = 'session' and client_kind = 'tui' and revoked_at is null`,
		)
		check(credentials.length > 0, "a live credentials row with client_kind 'tui' exists")
	}

	return {
		status,
		query,
		sessionStatus,
		untilStatus,
		browser,
		refOf,
		clickRef,
		cli,
		cliSignIn,
		onlineHost,
		tuiSignIn,
	}
}
