#!/usr/bin/env bun
// Two members of one team steer one agent session together, end to end in two browsers:
// the host owner creates a task (prompt one), shares the session for prompting, and the guest sees the
// prompt and the agent's reply; each sees the other's edits to the shared prompt draft (y-durable-streams);
// the guest sends the draft and both see it and the reply.
//
// The daemon must run sessions with scripts/stub-claude-code (OPENLAYER_CLAUDE_PATH), so the check costs
// no model tokens and the reply is predictable: "stub reply: <prompt>".
//
// Against this worktree's devstack (started with OPENLAYER_CLAUDE_PATH set):
//   bun scripts/verify-multiplayer.ts --devstack
// Against any stack, given an operator command and a daemon owned by --host-owner-email:
//   bun scripts/verify-multiplayer.ts --app-url https://openlayer.example \
//     --admin-command 'docker compose -p openlayer exec -T api openlayer-admin' \
//     --host-owner-email owner@example.com --working-directory /home/agent/scratch
//
// It creates a guest user per run and gives the host owner a new password; both stay in the stack.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const repoRoot = new URL('..', import.meta.url).pathname
const agentBrowserBin = join(repoRoot, 'node_modules/.bin/agent-browser')

interface StackTarget {
	appUrl: string
	adminCommand: string[]
	adminCwd: string
	hostOwnerEmail: string
	workingDirectory: string
}

interface Member {
	label: string
	email: string
	password: string
	browserSession: string
	browserProfile: string
}

const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const scratch = mkdtempSync(join(tmpdir(), `verify-multiplayer-${runId}-`))

function log(message: string) {
	console.log(`[verify-multiplayer] ${message}`)
}

async function run(command: string[], options: { cwd?: string; env?: Record<string, string> } = {}) {
	const child = Bun.spawn(command, {
		cwd: options.cwd,
		env: { ...process.env, ...options.env },
		stdout: 'pipe',
		stderr: 'pipe',
	})
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	return { stdout, stderr, exitCode }
}

async function browser(member: Member, ...args: string[]): Promise<unknown> {
	const result = await run([agentBrowserBin, ...args, '--json'], {
		env: { AGENT_BROWSER_SESSION: member.browserSession, AGENT_BROWSER_PROFILE: member.browserProfile },
	})
	const parsed = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? 'null')
	if (!parsed?.success) {
		throw new Error(`agent-browser ${args[0]} failed for ${member.label}: ${parsed?.error ?? result.stderr}`)
	}
	return parsed.data
}

async function evaluate<T>(member: Member, expression: string): Promise<T> {
	const data = (await browser(member, 'eval', expression)) as { result: T }
	return data.result
}

async function waitFor(description: string, timeoutMs: number, probe: () => Promise<boolean>) {
	const deadline = Date.now() + timeoutMs
	while (Date.now() < deadline) {
		if (await probe().catch(() => false)) return
		await Bun.sleep(1000)
	}
	throw new Error(`timed out after ${timeoutMs / 1000}s waiting for ${description}`)
}

const pageHasText = (member: Member, text: string) =>
	evaluate<boolean>(member, `document.body.innerText.includes(${JSON.stringify(text)})`)

const draftText = (member: Member) =>
	evaluate<string>(member, `document.querySelector('.ProseMirror')?.innerText ?? ''`)

async function issuePasswordLink(target: StackTarget, email: string): Promise<string> {
	const result = await run([...target.adminCommand, 'make-admin', email, '--password-link'], { cwd: target.adminCwd })
	const link = /link to set a (?:new )?password: (\S+)/i.exec(result.stdout)?.[1]
	if (result.exitCode !== 0 || !link) {
		// The output holds a one-time setup link, so only stderr is shown.
		throw new Error(`openlayer-admin make-admin ${email} failed (exit ${result.exitCode}): ${result.stderr}`)
	}
	return link
}

const pageStateProbe = (appOrigin: string) => `(() => {
	const path = location.pathname
	const app = location.origin === ${JSON.stringify(appOrigin)}
	if (document.querySelector('input[name=confirmPassword]')) return 'set-password'
	if (document.querySelector('input[type=password]')) return 'enter-password'
	if (path.includes('/authenticator/set')) return 'choose-method'
	if (path.includes('/loginname')) return 'login-name'
	if (path.includes('/verify')) return 'verify'
	if (app && path.startsWith('/auth')) return 'signing-in'
	// Signed in once the shell shows the account menu; before that the app is still loading.
	if (app && document.querySelector('[aria-label="Open account menu"]')) return 'signed-in'
	return 'other'
})()`

async function signIn(target: StackTarget, member: Member, setupLink: string) {
	const pageState = pageStateProbe(new URL(target.appUrl).origin)
	await browser(member, 'set', 'viewport', '1600', '1000')
	await browser(member, 'open', setupLink)
	await waitFor(`${member.label} to sign in`, 120_000, async () => {
		switch (await evaluate<string>(member, pageState)) {
			case 'set-password':
				await browser(member, 'fill', 'input[name=password]', member.password)
				await browser(member, 'fill', 'input[name=confirmPassword]', member.password)
				await browser(member, 'click', 'button[type=submit]')
				return false
			case 'enter-password':
				await browser(member, 'fill', 'input[type=password]', member.password)
				await browser(member, 'press', 'Enter')
				return false
			case 'login-name':
				await browser(member, 'fill', 'input:not([type=hidden])', member.email)
				await browser(member, 'press', 'Enter')
				return false
			case 'choose-method':
				await browser(member, 'click', 'a[href*="password"]')
				return false
			case 'verify':
				await browser(member, 'click', 'button[type=submit]')
				return false
			case 'signed-in':
				return true
			default:
				return false
		}
	})
	await dismissDevelopmentNotice(member)
	// The host owner persists across runs, so after five sessions the first-session hotkeys guide opens
	// in each fresh profile and covers the prompt editor.
	await evaluate(member, `localStorage.setItem('openlayer-hotkeys-guide-shown', 'true')`)
	log(`${member.label} signed in`)
}

async function dismissDevelopmentNotice(member: Member) {
	const data = (await browser(member, 'get', 'count', '[aria-label="Dismiss development performance notice"]')) as {
		count: number
	}
	if (data.count > 0) await browser(member, 'click', '[aria-label="Dismiss development performance notice"]')
}

async function chooseMenuItem(member: Member, menuButton: string, item: string) {
	const openItems = async () =>
		((await browser(member, 'get', 'count', '[role=menuitemradio]')) as { count: number }).count
	await waitFor(`the ${menuButton} menu to open`, 15_000, async () => {
		if ((await openItems()) > 0) return true
		await browser(member, 'find', 'role', 'button', 'click', '--name', menuButton)
		return false
	})
	await browser(member, 'find', 'role', 'menuitemradio', 'click', '--name', item)
	await waitFor(`the ${menuButton} menu to close`, 10_000, async () => (await openItems()) === 0)
}

// New tasks start team-shared at read (decision E22), and only someone who can prompt the task can be invited.
async function shareTaskForEditing(owner: Member, guest: Member) {
	const levels = '[role=dialog] [role=combobox]'
	await browser(owner, 'find', 'role', 'button', 'click', '--name', 'Task actions')
	await browser(owner, 'find', 'role', 'menuitem', 'click', '--name', 'Manage permissions')
	await browser(owner, 'wait', levels)
	await browser(owner, 'find', 'last', levels, 'click')
	await browser(owner, 'keyboard', 'type', guest.email)
	await browser(owner, 'find', 'role', 'option', 'click', '--name', guest.email)
	await waitFor('the guest to get a read grant', 30_000, () => pageHasText(owner, 'User added with read permission'))
	// The rows are the team share, then the guest, then the add-user picker.
	await browser(owner, 'find', 'nth', '1', levels, 'click')
	await browser(owner, 'find', 'role', 'option', 'click', '--name', 'Edit')
	await waitFor('the guest to get an edit grant', 30_000, () => pageHasText(owner, 'User permission set to edit'))
	await browser(owner, 'press', 'Escape')
	log(`host owner gave ${guest.label} edit access to the task`)
}

async function createTaskSession(target: StackTarget, owner: Member, guest: Member, prompt: string): Promise<string> {
	await browser(owner, 'open', new URL('/tasks/new', target.appUrl).href)
	await browser(owner, 'wait', '[aria-label="Task prompt"][contenteditable]')
	await dismissDevelopmentNotice(owner)
	await browser(owner, 'find', 'role', 'button', 'click', '--name', 'Working directory')
	await browser(owner, 'wait', '[role=combobox][aria-expanded=true]')
	await browser(owner, 'keyboard', 'type', target.workingDirectory)
	await browser(owner, 'find', 'role', 'option', 'click', '--name', `Use directory ${target.workingDirectory}`)
	await chooseMenuItem(owner, 'Workflow: RPI', 'Freeform')
	await chooseMenuItem(owner, 'Workspace timing: Worktree later', 'No worktree')
	await browser(owner, 'click', '[aria-label="Task prompt"][contenteditable]')
	await browser(owner, 'keyboard', 'type', prompt)
	await browser(owner, 'press', 'Meta+Enter')
	let sessionPath = ''
	await waitFor('the task page to list its session', 60_000, async () => {
		sessionPath = await evaluate<string>(
			owner,
			`document.querySelector('a[href^="/sessions/"]')?.getAttribute('href') ?? ''`,
		)
		return sessionPath !== ''
	})
	await shareTaskForEditing(owner, guest)
	const sessionUrl = new URL(sessionPath, target.appUrl).href
	await browser(owner, 'open', sessionUrl)
	await browser(owner, 'wait', '[aria-label="Multiplayer prompting"]')
	await dismissDevelopmentNotice(owner)
	log(`host owner created ${sessionUrl}`)
	return sessionUrl
}

async function grantPrompting(owner: Member, guest: Member) {
	await browser(owner, 'find', 'role', 'button', 'click', '--name', 'Multiplayer prompting')
	const dialog = '[data-testid="multiplayer-prompting-dialog"]'
	const enableFirst = !(await evaluate<boolean>(owner, `Boolean(document.querySelector('${dialog}'))`))
	if (enableFirst) {
		// An admin sees a confirmation first when the server has multiplayer prompting off.
		await browser(owner, 'click', '[aria-label="Acknowledge multiplayer prompting machine access warning"]')
		await browser(owner, 'find', 'role', 'button', 'click', '--name', 'Enable')
		// Enabling closes the confirmation instead of opening the share dialog.
		await waitFor('the enable confirmation', 30_000, () =>
			pageHasText(owner, 'Multiplayer prompting enabled for your organization'),
		)
		await browser(owner, 'find', 'role', 'button', 'click', '--name', 'Multiplayer prompting')
		await browser(owner, 'wait', dialog)
	}
	await browser(owner, 'click', `${dialog} [role=combobox]`)
	await browser(owner, 'keyboard', 'type', guest.email)
	await browser(owner, 'find', 'role', 'option', 'click', '--name', guest.email)
	// The people picker stays mounted during its close animation and swallows clicks on the dialog below.
	await waitFor(
		'the people picker to close',
		10_000,
		async () =>
			((await browser(owner, 'get', 'count', '[data-radix-popper-content-wrapper]')) as { count: number })
				.count === 0,
	)
	await browser(owner, 'find', 'role', 'button', 'click', '--name', 'No limit')
	await browser(owner, 'press', 'Meta+Enter')
	await waitFor('the prompt access confirmation', 30_000, () => pageHasText(owner, 'Prompt access granted'))
	log(`host owner granted ${guest.label} prompt access`)
}

async function typeIntoDraft(member: Member, text: string) {
	await browser(member, 'click', '.ProseMirror')
	await browser(member, 'press', 'End')
	await browser(member, 'keyboard', 'type', text)
}

async function verify(target: StackTarget) {
	const member = (label: string, email: string): Member => ({
		label,
		email,
		password: `Mp1-${crypto.randomUUID()}`,
		browserSession: `verify-multiplayer-${runId}-${label}`,
		browserProfile: join(scratch, `profile-${label}`),
	})
	const owner = member('owner', target.hostOwnerEmail)
	const guest = member('guest', `multiplayer-guest-${runId}@openlayer.localhost`)
	const members = [owner, guest]
	try {
		for (const m of members) mkdirSync(m.browserProfile, { recursive: true })
		const [ownerLink, guestLink] = [
			await issuePasswordLink(target, owner.email),
			await issuePasswordLink(target, guest.email),
		]
		await Promise.all([signIn(target, owner, ownerLink), signIn(target, guest, guestLink)])

		const firstPrompt = `multiplayer prompt one ${runId}`
		const sessionUrl = await createTaskSession(target, owner, guest, firstPrompt)
		await grantPrompting(owner, guest)
		await browser(guest, 'open', sessionUrl)
		await dismissDevelopmentNotice(guest)
		for (const m of members) {
			await waitFor(
				`${m.label} to see the host owner's prompt and the agent reply`,
				90_000,
				async () => (await pageHasText(m, firstPrompt)) && (await pageHasText(m, `stub reply: ${firstPrompt}`)),
			)
		}
		log("both see the host owner's prompt and the agent reply")

		const ownerDraft = `owner draft ${runId}`
		const guestDraft = `guest draft ${runId}`
		await typeIntoDraft(owner, ownerDraft)
		await waitFor("the guest to see the owner's draft edit", 30_000, async () =>
			(await draftText(guest)).includes(ownerDraft),
		)
		await typeIntoDraft(guest, ` ${guestDraft}`)
		await waitFor("the owner to see the guest's draft edit", 30_000, async () =>
			(await draftText(owner)).includes(guestDraft),
		)
		log('both see each other edit the shared prompt draft')

		await browser(guest, 'click', '.ProseMirror')
		await browser(guest, 'press', 'Meta+Enter')
		for (const m of members) {
			await waitFor(`${m.label} to see the guest's prompt and the agent reply`, 90_000, async () =>
				// The sent draft leaves the editor, so the draft appears twice: the guest's prompt and the stub's echo.
				evaluate<boolean>(
					m,
					`document.body.innerText.split(${JSON.stringify(guestDraft)}).length - 1 >= 2 && document.body.innerText.includes(${JSON.stringify(guest.email)})`,
				),
			)
		}
		log("both see the guest's prompt and the agent reply")
		log('passed')
	} catch (error) {
		for (const m of members) {
			const screenshot = join(scratch, `failure-${m.label}.png`)
			await browser(m, 'screenshot', screenshot).catch(() => undefined)
			log(`${m.label} screenshot: ${screenshot}`)
		}
		throw error
	} finally {
		for (const m of members) await browser(m, 'close').catch(() => undefined)
	}
}

async function devstackTarget(): Promise<StackTarget> {
	const result = await run(['bun', 'apps/devstack/src/cli.ts', 'status', '--json'], { cwd: repoRoot })
	const status = JSON.parse(result.stdout)
	if (!status.routes?.ui) {
		throw new Error('no devstack for this worktree: run bun --bun run devstack sync --compose --seed')
	}
	const workingDirectory = join(scratch, 'working-directory')
	mkdirSync(workingDirectory)
	return {
		appUrl: status.routes.ui,
		adminCommand: ['bun', '--env-file=../../.env', 'src/openlayer-admin.ts'],
		adminCwd: join(repoRoot, 'apps/openlayer-api'),
		// The person `devstack daemon-credential` mints the dev daemon's credential for.
		hostOwnerEmail: 'dev-daemon@openlayer.localhost',
		workingDirectory,
	}
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: {
			devstack: { type: 'boolean', default: false },
			'app-url': { type: 'string' },
			'admin-command': { type: 'string' },
			'host-owner-email': { type: 'string' },
			'working-directory': { type: 'string' },
		},
	})
	let failed = false
	try {
		const target = values.devstack
			? await devstackTarget()
			: {
					appUrl: values['app-url'] ?? '',
					adminCommand: (values['admin-command'] ?? '').split(' ').filter(Boolean),
					adminCwd: repoRoot,
					hostOwnerEmail: values['host-owner-email'] ?? '',
					workingDirectory: values['working-directory'] ?? '',
				}
		const missing = Object.entries(target).filter(([, value]) => value.length === 0)
		if (missing.length > 0)
			throw new Error(`missing: ${missing.map(([key]) => key).join(', ')} (or pass --devstack)`)
		await verify(target)
	} catch (error) {
		failed = true
		console.error(`[verify-multiplayer] FAILED: ${error instanceof Error ? error.message : String(error)}`)
	} finally {
		if (!failed) rmSync(scratch, { recursive: true, force: true })
	}
	process.exit(failed ? 1 : 0)
}
