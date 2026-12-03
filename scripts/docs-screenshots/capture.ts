#!/usr/bin/env bun
// Regenerates every image in docs/images from this worktree's seeded devstack. Each step converges, so a
// rerun reuses the signed-in browser profile, the running daemon, and the demo tasks it already created.

import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, openSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { DEMO_DIRECTORY_PLACEHOLDER, DEMO_REPOSITORY_FILES, DEMO_TASKS, SHOTS, type DemoTask } from './shots'

const repoRoot = resolve(import.meta.dir, '../..')
const imagesDir = join(repoRoot, 'docs/images')
// Outside the home directory, so no screenshot shows a user name in a path.
const demoRepository = '/tmp/openlayer-docs-demo/notes-cli'
const cliArguments = ['--bun', join(repoRoot, 'apps', 'cli', 'src', 'index.ts'), '--local']
const HOST_ALIAS = 'workstation'
const VIEWPORT = { width: 1440, height: 900 }
// The devstack shows a Vite notice and the stack name in the status bar; a production instance shows neither.
const HIDE_DEVELOPMENT_CHROME = `
	document.querySelector('[aria-label="Dismiss development performance notice"]')?.click();
	const stackLabels = [...document.querySelectorAll('body *')].filter((node) => /^devstk-\\S+$/i.test(node.textContent.trim()));
	for (const node of stackLabels) if (!stackLabels.some((other) => other !== node && node.contains(other))) node.style.visibility = 'hidden';
`

type Stack = { id: string; routes: { ui: string; api: string; sync: string } }

function run(command: string[], options: { env?: NodeJS.ProcessEnv; input?: string; allowFailure?: boolean } = {}) {
	const result = spawnSync(command[0]!, command.slice(1), {
		cwd: repoRoot,
		env: options.env ?? process.env,
		input: options.input,
		encoding: 'utf8',
	})
	if (result.status !== 0 && !options.allowFailure) {
		throw new Error(`${command.join(' ')} exited with ${result.status}: ${result.stderr || result.stdout}`)
	}
	return result.stdout.trim()
}

function readStack(): Stack {
	const stack = JSON.parse(run(['bun', '--bun', 'run', 'devstack', 'status', '--json'])) as Stack
	const status = run(['bun', '--bun', 'run', 'devstack', 'status'])
	if (!/API healthcheck: passed/.test(status)) {
		throw new Error('The devstack API is not running. Start it with `bun --bun run openlayer`, then rerun.')
	}
	return stack
}

function sql(query: string): string {
	return run([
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
		query,
	])
}

function quote(value: string): string {
	return `'${value.replaceAll("'", "''")}'`
}

function browser(stack: Stack) {
	const env = {
		...process.env,
		PATH: `${join(repoRoot, 'node_modules/.bin')}:${process.env.PATH}`,
		AGENT_BROWSER_SESSION: `openlayer-${stack.id}`,
		AGENT_BROWSER_PROFILE: join(homedir(), '.agent-browser/profiles', `openlayer-${stack.id}`),
	}
	// Radix popovers animate out, and agent-browser refuses a click while one still covers the target.
	const exec = (...args: string[]): string => {
		for (let attempt = 1; ; attempt++) {
			try {
				return run(['agent-browser', ...args], { env })
			} catch (error) {
				if (attempt === 10 || !String(error).includes('is covered by')) throw error
				Bun.sleepSync(300)
			}
		}
	}
	return {
		exec,
		evaluate: (script: string) => run(['agent-browser', 'eval', '--stdin'], { env, input: script }),
		url: () => exec('get', 'url'),
		open: (url: string) => {
			exec('open', url)
			exec('set', 'viewport', String(VIEWPORT.width), String(VIEWPORT.height))
		},
		waitForText: (text: string) => exec('wait', '--text', text),
	}
}

type Browser = ReturnType<typeof browser>

async function signIn(page: Browser, stack: Stack): Promise<void> {
	page.open(stack.routes.ui)
	await Bun.sleep(3000)
	if (!page.url().includes('/ui/v2/login')) return
	const email = process.env.DEVSTACK_LOCAL_USER_EMAIL
	const password = process.env.DEVSTACK_LOCAL_USER_PASSWORD
	if (!email || !password) {
		throw new Error('Add DEVSTACK_LOCAL_USER_EMAIL and DEVSTACK_LOCAL_USER_PASSWORD to the root .env, then rerun.')
	}
	page.exec('find', 'first', 'input[name="loginName"], input[type="text"]', 'fill', email)
	page.exec('press', 'Enter')
	page.exec('wait', 'input[type=password]')
	page.exec('find', 'first', 'input[type=password]', 'fill', password)
	page.exec('press', 'Enter')
	page.exec('wait', '--url', `${stack.routes.ui}/**`)
}

function cliEnvironment(stack: Stack): NodeJS.ProcessEnv {
	const caddyDataDir = run(['caddy', 'environ'])
		.split('\n')
		.find((line) => line.startsWith('caddy.AppDataDir='))
		?.slice('caddy.AppDataDir='.length)
	return {
		...process.env,
		OPENLAYER_API_ORIGIN: stack.routes.api,
		OPENLAYER_SYNC_ORIGIN: stack.routes.sync,
		OPENLAYER_APP_ORIGIN: stack.routes.ui,
		OPENLAYER_HOME: join(homedir(), '.openlayer', `openlayer-${stack.id}`),
		NODE_EXTRA_CA_CERTS: `${caddyDataDir}/pki/authorities/local/root.crt`,
	}
}

/** Signs the CLI in through the device flow, approving the code in the already signed-in browser. */
async function signInCli(page: Browser, stack: Stack, env: NodeJS.ProcessEnv): Promise<void> {
	const login = spawn(process.execPath, [...cliArguments, 'login'], {
		cwd: repoRoot,
		env: { ...env, BROWSER: 'true' },
	})
	let output = ''
	login.stdout.on('data', (chunk) => (output += chunk))
	login.stderr.on('data', (chunk) => (output += chunk))
	const exited = new Promise<number | null>((done) => login.on('exit', done))
	let deviceUrl: string | undefined
	for (let attempt = 0; attempt < 30 && !deviceUrl; attempt++) {
		await Bun.sleep(500)
		deviceUrl = /https:\/\/\S+\/device\?user_code=\S+/.exec(output)?.[0]
	}
	if (!deviceUrl) throw new Error(`The CLI did not print a device URL:\n${output}`)
	page.open(deviceUrl)
	page.exec('find', 'role', 'button', 'click', '--name', 'Continue')
	page.exec('find', 'role', 'button', 'click', '--name', 'Allow')
	if ((await exited) !== 0) throw new Error(`openlayer login failed:\n${output}`)
}

async function ensureOnlineHost(page: Browser, stack: Stack): Promise<void> {
	if (sql("select count(*) from online_hosts where status = 'online'") !== '0') return
	const env = cliEnvironment(stack)
	await signInCli(page, stack, env)
	const log = openSync(join(repoRoot, 'node_modules/.cache/docs-screenshots-daemon.log'), 'a')
	spawn(process.execPath, [...cliArguments, 'daemon', 'launch'], {
		cwd: repoRoot,
		env,
		detached: true,
		stdio: ['ignore', log, log],
	}).unref()
	for (let attempt = 0; attempt < 60; attempt++) {
		if (sql("select count(*) from online_hosts where status = 'online'") !== '0') return
		await Bun.sleep(1000)
	}
	throw new Error('The daemon did not come online. Read node_modules/.cache/docs-screenshots-daemon.log.')
}

/** Shows the host as "workstation", so no screenshot carries the real machine name. */
async function aliasOnlineHost(page: Browser, stack: Stack): Promise<void> {
	const aliased = `select count(*) from host_aliases a join online_hosts o on o.host_id = a.host_id and o.status = 'online' where a.display_name = ${quote(HOST_ALIAS)}`
	if (sql(aliased) !== '0') return
	page.open(`${stack.routes.ui}/settings/daemons`)
	page.waitForText('Launch token')
	page.exec('find', 'first', 'button[aria-label="Edit alias"]', 'click')
	page.exec('find', 'role', 'textbox', 'fill', HOST_ALIAS, '--name', 'Host name')
	page.exec('find', 'role', 'button', 'click', '--name', 'Save alias')
	page.waitForText(HOST_ALIAS)
}

function ensureDemoRepository(): void {
	mkdirSync(demoRepository, { recursive: true })
	for (const [path, content] of Object.entries(DEMO_REPOSITORY_FILES))
		writeFileSync(join(demoRepository, path), content)
	const git = (...args: string[]) =>
		run([
			'git',
			'-C',
			demoRepository,
			'-c',
			'user.name=openlayer docs',
			'-c',
			'user.email=docs@openlayer.localhost',
			...args,
		])
	if (run(['git', '-C', demoRepository, 'rev-parse', '--git-dir'], { allowFailure: true }) === '')
		git('init', '-q', '-b', 'main')
	git('add', '-A')
	if (git('status', '--porcelain') !== '') git('commit', '-q', '-m', 'Add the notes CLI')
}

function taskId(task: DemoTask): string | undefined {
	return sql(`select id from tasks where name = ${quote(task.name)} and not archived limit 1`) || undefined
}

async function createTask(page: Browser, stack: Stack, task: DemoTask): Promise<void> {
	page.open(`${stack.routes.ui}/tasks/new`)
	page.waitForText('What should we build today?')
	page.exec('find', 'role', 'button', 'click', '--name', 'Working directory')
	page.exec('find', 'role', 'combobox', 'fill', demoRepository)
	page.exec('press', 'Enter')
	page.exec('press', 'Escape')
	page.exec('focus', '[contenteditable]')
	page.exec('press', 'Meta+a')
	page.exec('keyboard', 'type', task.prompt)
	// The composer generates a title from the prompt first; wait for it so ours replaces it.
	page.exec('wait', 'button[title="Edit title"]')
	page.exec('click', 'button[title="Edit title"]')
	page.exec('find', 'role', 'textbox', 'fill', task.name, '--name', 'Task title')
	page.exec('press', 'Enter')
	page.exec('click', 'button[aria-label^="Workflow:"]')
	page.exec('find', 'role', 'menuitemradio', 'click', '--name', task.workflow)
	page.exec('focus', '[contenteditable]')
	page.exec('press', 'Meta+Enter')
	page.exec('wait', '--url', `${stack.routes.ui}/tasks/*`)
}

async function waitForSessions(task: DemoTask, id: string): Promise<void> {
	const settled = `select count(*) from sessions where task_id = ${quote(id)} and status in ('ready_for_input', 'needs_approval', 'interrupted', 'failed')`
	for (let attempt = 0; attempt < 120; attempt++) {
		if (Number(sql(settled)) >= task.settledSessions) return
		await Bun.sleep(5000)
	}
	throw new Error(
		`The demo task "${task.name}" did not reach ${task.settledSessions} settled sessions in 10 minutes.`,
	)
}

function clearComposer(page: Browser, stack: Stack): void {
	page.open(`${stack.routes.ui}/tasks/new`)
	page.waitForText('What should we build today?')
	page.exec('focus', '[contenteditable]')
	page.exec('press', 'Meta+a')
	page.exec('press', 'Backspace')
	page.exec('wait', '1000')
}

function archiveDraft(page: Browser, stack: Stack, namePrefix: string): void {
	const unarchived = `select count(*) from tasks where is_draft and not archived and name like ${quote(`${namePrefix}%`)}`
	if (sql(unarchived) === '0') return
	page.open(stack.routes.ui)
	page.exec('wait', '[role="tab"]')
	page.exec('find', 'role', 'tab', 'click', '--name', 'DRAFTS')
	page.waitForText(namePrefix)
	// Radix opens menus on pointer events, so mark the row's menu button and let agent-browser click it.
	const marked = page.evaluate(`(() => {
		const row = [...document.querySelectorAll('tr, [role="row"]')].find((candidate) => candidate.textContent.includes(${JSON.stringify(namePrefix)}));
		row?.querySelector('button[aria-label="Task actions"]')?.setAttribute('data-docs-target', '');
		return Boolean(row);
	})()`)
	if (!marked.includes('true')) throw new Error(`Could not find the draft "${namePrefix}" to archive.`)
	page.exec('click', '[data-docs-target]')
	page.exec('find', 'role', 'menuitem', 'click', '--name', 'Archive')
}

async function main(): Promise<void> {
	const stack = readStack()
	const page = browser(stack)
	mkdirSync(join(repoRoot, 'node_modules/.cache'), { recursive: true })
	mkdirSync(imagesDir, { recursive: true })
	await signIn(page, stack)
	await ensureOnlineHost(page, stack)
	await aliasOnlineHost(page, stack)
	ensureDemoRepository()
	const taskIds = new Map<string, string>()
	for (const task of DEMO_TASKS) {
		if (!taskId(task)) await createTask(page, stack, task)
		const id = taskId(task)
		if (!id) throw new Error(`Could not find the demo task "${task.name}" after creating it.`)
		await waitForSessions(task, id)
		taskIds.set(task.key, id)
	}
	const only = process.argv.slice(2)
	for (const shot of SHOTS.filter((candidate) => only.length === 0 || only.includes(candidate.file))) {
		page.open(`${stack.routes.ui}${shot.path(taskIds)}`)
		page.waitForText(shot.waitForText)
		for (const action of shot.actions ?? []) {
			page.exec(...action.map((arg) => (arg === DEMO_DIRECTORY_PLACEHOLDER ? demoRepository : arg)))
		}
		await Bun.sleep(1500)
		page.evaluate(HIDE_DEVELOPMENT_CHROME)
		page.exec('screenshot', join(imagesDir, shot.file))
		console.log(`docs-screenshots: wrote docs/images/${shot.file}`)
	}
	// Composer shots leave their prompt in the browser profile and save it as a draft; leave neither behind.
	const draftNames = new Set(SHOTS.flatMap((shot) => (shot.leavesDraftNamed ? [shot.leavesDraftNamed] : [])))
	if (draftNames.size > 0) clearComposer(page, stack)
	for (const name of draftNames) archiveDraft(page, stack, name)
}

await main()
